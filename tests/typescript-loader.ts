import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import fsp from "fs/promises";
import * as os from "os";
import * as path from "path";
import { isVersionAtLeast } from "./fixture-helpers.js";
import { Harness } from "./utils.js";

// The published bundles load the TypeScript compiler API through
// src/typescript/index.ts. The other tests exercise it only with whatever
// `typescript` this repository has installed, so smoke-test the actual dist
// bundles in a synthetic node_modules with different `typescript`
// installations.

const SAMPLE_DTS = `export interface Foo {
  bar: number;
}
export type Bar = Foo["bar"];
`;

const CONSUMER_MJS = `import { rollup } from "rollup";
import dts from "rollup-plugin-dts";

const bundle = await rollup({ input: "src/index.d.ts", plugins: [dts()], onwarn() {} });
const { output } = await bundle.generate({ format: "es" });
process.stdout.write(output[0].code);
`;

const CONSUMER_CJS = `const dts = require("rollup-plugin-dts");
if (typeof dts.default !== "function") {
  throw new Error("unexpected default export: " + typeof dts.default);
}
`;

const CONSUMER_CONFIG = `import dts from "rollup-plugin-dts";

export default {
  input: "src/index.d.ts",
  output: { file: "out/index.d.ts", format: "es" },
  plugins: [dts()],
};
`;

// type-checks the public types of the plugin, e.g. in a rollup.config.ts
const CONSUMER_TYPES = `import dts from "rollup-plugin-dts";

dts({ compilerOptions: { module: "nodenext", target: "es2022", lib: ["es2022"], strict: true } });
dts({ compilerOptions: { paths: { "~/*": ["./src/*"] } } });
`;

const CONSUMER_TYPES_CLASSIC = `import ts from "typescript";
import dts, { type Options } from "rollup-plugin-dts";

dts({ compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 } });
// @ts-expect-error boolean options are still checked
dts({ compilerOptions: { strict: "yes" } });

// existing \`ts.CompilerOptions\` values are still accepted
declare const existing: ts.CompilerOptions;
dts({ compilerOptions: existing });

// the option also accepts the tsconfig.json form, so reading it back as \`ts.CompilerOptions\` needs a cast
declare const options: Options;
// @ts-expect-error e.g. \`module\` may be a string
const readBack: ts.CompilerOptions | undefined = options.compilerOptions;
void readBack;
`;

const CONSUMER_TYPES_NATIVE = `import type { RawCompilerOptions } from "typescript/sync";
import dts from "rollup-plugin-dts";

declare const options: RawCompilerOptions;
dts({ compilerOptions: options });
`;

// use junctions so directory links work on Windows without elevated privileges
async function link(target: string, linkPath: string) {
  await fsp.mkdir(path.dirname(linkPath), { recursive: true });
  await fsp.symlink(target, linkPath, "junction");
}

async function unlink(linkPath: string) {
  await fsp.rm(linkPath, { recursive: true, force: true });
}

async function createFixture(tempRoot: string) {
  const pkg = JSON.parse(await fsp.readFile(path.resolve("package.json"), "utf-8"));
  const pluginDir = path.join(tempRoot, "node_modules", "rollup-plugin-dts");

  await fsp.mkdir(path.join(tempRoot, "src"), { recursive: true });
  await fsp.writeFile(path.join(tempRoot, "package.json"), '{ "type": "module" }\n');
  await fsp.writeFile(path.join(tempRoot, "src", "index.d.ts"), SAMPLE_DTS);
  await fsp.writeFile(path.join(tempRoot, "consumer.mjs"), CONSUMER_MJS);
  await fsp.writeFile(path.join(tempRoot, "consumer.cjs"), CONSUMER_CJS);
  await fsp.writeFile(path.join(tempRoot, "rollup.config.mjs"), CONSUMER_CONFIG);
  await fsp.writeFile(path.join(tempRoot, "types.ts"), CONSUMER_TYPES);
  await fsp.writeFile(path.join(tempRoot, "types-classic.ts"), CONSUMER_TYPES_CLASSIC);
  await fsp.writeFile(path.join(tempRoot, "types-native.ts"), CONSUMER_TYPES_NATIVE);

  await fsp.mkdir(pluginDir, { recursive: true });
  // dist must be copied, not linked: Node resolves modules to their real path,
  // so a linked dist would make the loader resolve `typescript` from this repo's
  // node_modules and defeat the fixture isolation
  await fsp.cp(path.resolve("dist"), path.join(pluginDir, "dist"), { recursive: true });
  await fsp.writeFile(
    path.join(pluginDir, "package.json"),
    JSON.stringify({ name: "rollup-plugin-dts", type: pkg.type, main: pkg.main, exports: pkg.exports }, null, 2),
  );

  const runtimeDeps = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.optionalDependencies ?? {}), "rollup"];
  for (const dep of runtimeDeps) {
    await link(path.resolve("node_modules", dep), path.join(tempRoot, "node_modules", dep));
  }
}

// A TypeScript 4.5 - 6.x package with the classic compiler API: node_modules/typescript
// when CI replaced it with an older version, and the @typescript/typescript6
// devDependency otherwise.
function findClassicTypeScript() {
  for (const candidate of ["node_modules/typescript", "node_modules/@typescript/typescript6"]) {
    const dir = path.resolve(candidate);
    try {
      if (Number(readVersion(dir).split(".")[0]) < 7) {
        return dir;
      }
    } catch {
      // not installed
    }
  }
  throw new Error("no TypeScript 4.5 - 6.x installation found for the typescript-loader test");
}

// a `typescript` package that exports nothing but its version
async function createTypeScriptStub(dir: string, version: string) {
  await fsp.mkdir(path.join(dir, "lib"), { recursive: true });
  await fsp.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "typescript", version, type: "module", exports: { ".": "./lib/version.cjs" } }),
  );
  await fsp.writeFile(
    path.join(dir, "lib", "version.cjs"),
    `module.exports = { version: ${JSON.stringify(version)} };\n`,
  );
}

function readVersion(dir: string): string {
  return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8")).version;
}

// type-checks `files` with the TypeScript compiler in `typescriptDir`, which must also be the
// `typescript` package of the fixture; the config is not named tsconfig.json, which the plugin
// would load in the other steps
async function assertTypes(tempRoot: string, typescriptDir: string, files: Array<string>) {
  const tsconfig = {
    compilerOptions: {
      noEmit: true,
      strict: true,
      skipLibCheck: false,
      target: "es2022",
      lib: ["esnext"],
      module: "nodenext",
      types: [],
    },
    files,
  };
  await fsp.writeFile(path.join(tempRoot, "tsconfig.types.json"), JSON.stringify(tsconfig));
  const tsc = runNode(tempRoot, [path.join(typescriptDir, "lib", "tsc.js"), "-p", "tsconfig.types.json"]);
  assert.strictEqual(tsc.status, 0, `${tsc.stdout}${tsc.stderr}`);
}

function runNode(cwd: string, args: Array<string>) {
  return spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
}

function assertBundles(tempRoot: string) {
  const esm = runNode(tempRoot, ["consumer.mjs"]);
  assert.strictEqual(esm.status, 0, esm.stderr);
  assert.ok(esm.stdout.includes("interface Foo"), esm.stdout);
  const cjs = runNode(tempRoot, ["consumer.cjs"]);
  assert.strictEqual(cjs.status, 0, cjs.stderr);
}

export default (t: Harness) => {
  t.test("typescript-loader", async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "rollup-plugin-dts-loader-"));
    const tsLink = path.join(tempRoot, "node_modules", "typescript");
    const ts6Link = path.join(tempRoot, "node_modules", "@typescript", "typescript6");
    const tsClassic = findClassicTypeScript();
    // devDependency alias of this repo
    const ts71 = path.resolve("node_modules/@typescript/native");
    // TypeScript 7.0 exports nothing but its version and an unstable preview API, which the
    // plugin does not load, so a stub models it exactly
    const ts70 = path.join(tempRoot, "typescript-7.0");

    try {
      await createFixture(tempRoot);
      await createTypeScriptStub(ts70, "7.0.2");

      // typescript 4.5 - 6.x: the API comes straight from the user's package
      await link(tsClassic, tsLink);
      assertBundles(tempRoot);
      // the published `.d.mts` and `.d.cts` files are only readable by TypeScript 4.7+
      if (isVersionAtLeast(readVersion(tsClassic), "4.7")) {
        await assertTypes(tempRoot, tsClassic, ["types.ts", "types-classic.ts"]);
      }

      // typescript 7.1+: the new API of the user's package
      await unlink(tsLink);
      await link(ts71, tsLink);
      assertBundles(tempRoot);
      await assertTypes(tempRoot, ts71, ["types.ts", "types-native.ts"]);

      // typescript 7.1+ is preferred over an installed fallback, which would
      // throw if it was loaded
      const brokenFallback = path.join(tempRoot, "broken-typescript6");
      await fsp.mkdir(brokenFallback);
      await fsp.writeFile(
        path.join(brokenFallback, "package.json"),
        '{ "name": "@typescript/typescript6", "main": "index.js" }',
      );
      await fsp.writeFile(path.join(brokenFallback, "index.js"), 'throw new Error("fallback must not be loaded");');
      await link(brokenFallback, ts6Link);
      assertBundles(tempRoot);
      await unlink(ts6Link);

      // typescript 7.0 with the @typescript/typescript6 fallback installed
      await unlink(tsLink);
      await link(ts70, tsLink);
      await link(tsClassic, ts6Link);
      assertBundles(tempRoot);

      // the rollup cli loads the config file through its own bundling step,
      // so also cover that path importing the plugin
      const rollupBin = path.join(tempRoot, "node_modules", "rollup", "dist", "bin", "rollup");
      const cli = runNode(tempRoot, [rollupBin, "--config", "--silent"]);
      assert.strictEqual(cli.status, 0, `${cli.stdout}${cli.stderr}`);
      const cliOutput = await fsp.readFile(path.join(tempRoot, "out", "index.d.ts"), "utf-8");
      assert.ok(cliOutput.includes("interface Foo"), cliOutput);

      // a future typescript that no longer provides an entry point of the API: a clear error,
      // rather than the advice for TypeScript 7.0 or a silent fallback
      const ts799 = path.join(tempRoot, "typescript-7.99");
      await createTypeScriptStub(ts799, "7.99.0");
      await unlink(tsLink);
      await link(ts799, tsLink);
      const unsupported = runNode(tempRoot, ["consumer.mjs"]);
      assert.notStrictEqual(unsupported.status, 0, "expected the consumer to fail with typescript 7.99");
      assert.ok(
        unsupported.stderr.includes("does not support typescript@7.99.0: it does not provide `typescript/ast`"),
        unsupported.stderr,
      );
      await unlink(tsLink);
      await link(ts70, tsLink);

      // typescript 7.0 without the fallback: guided error
      await unlink(ts6Link);
      const missingFallback = runNode(tempRoot, ["consumer.mjs"]);
      assert.notStrictEqual(missingFallback.status, 0, "expected the consumer to fail without @typescript/typescript6");
      assert.ok(missingFallback.stderr.includes("npm install -D @typescript/typescript6"), missingFallback.stderr);

      // no typescript at all: guided error
      await unlink(tsLink);
      const missingTypeScript = runNode(tempRoot, ["consumer.mjs"]);
      assert.notStrictEqual(missingTypeScript.status, 0, "expected the consumer to fail without typescript");
      assert.ok(missingTypeScript.stderr.includes("npm install -D typescript"), missingTypeScript.stderr);
    } finally {
      await fsp.rm(tempRoot, { recursive: true, force: true });
    }
  });
};
