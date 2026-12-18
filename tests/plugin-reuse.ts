import * as assert from "assert";
import * as path from "path";
import { rollup, type Plugin } from "rollup";
import dts from "../src/index.js";
import { backend } from "../src/typescript/index.js";
import { Harness } from "./utils.js";

// With TypeScript 7.1+, programs live in a separate compiler process until they are released, so
// the plugin releases them once the last running build of a plugin instance ends (`buildEnd`), and
// each build creates new ones (`buildStart`). This checks that a plugin instance reused for builds
// that run one after another, as in watch mode, or at the same time, as with `Promise.all` over
// several `rollup()` calls, never uses a released program. The entries are `.ts` files with
// function bodies, because only those create programs, and a build without its programs would copy
// the bodies into the output. With TypeScript 4.5 - 6.x, releasing a program does nothing, so this
// only covers the release logic when the suite runs against TypeScript 7.1+.
//
// A build that fails in another plugin's `options` hook never reaches `buildEnd`, and one that fails
// in a sequential `buildStart` hook of another plugin reaches `buildEnd` without `buildStart`.
// Neither must keep later builds (e.g. watch-mode rebuilds) from releasing their programs.

const inputs = ["a", "b", "c", "d"].map((name) => path.resolve("tests/plugin-reuse-fixtures", `${name}.ts`));

async function build(plugin: Plugin, input: string) {
  const bundle = await rollup({ input, plugins: [plugin], onwarn() {} });
  const { output } = await bundle.generate({ format: "es" });
  await bundle.close();
  return output[0].code;
}

export default (t: Harness) => {
  t.test("plugin-reuse", async () => {
    const plugin = dts();

    const sequential: string[] = [];
    for (const input of inputs) {
      sequential.push(await build(plugin, input));
    }
    for (const code of sequential) {
      assert.match(code, /^declare function \w\(value: string\): number;$/m);
      assert.doesNotMatch(code, /return/);
    }

    const concurrent = await Promise.all(inputs.map((input) => build(plugin, input)));
    assert.deepStrictEqual(concurrent, sequential);
  });

  // Rollup calls neither `buildStart` nor `buildEnd` of the plugin when an `options` hook of another
  // plugin fails.
  const failingOptions: Plugin = {
    name: "failing-options",
    options() {
      throw new Error("options failed");
    },
  };

  // Rollup skips the `buildStart` hook of the plugin, but still calls its `buildEnd` hook, when a
  // sequential `buildStart` hook of another plugin fails before it.
  const failingBuildStart: Plugin = {
    name: "failing-build-start",
    buildStart: {
      sequential: true,
      order: "pre",
      handler() {
        throw new Error("buildStart failed");
      },
    },
  };

  for (const [name, failingPlugin, error] of [
    ["failed-options", failingOptions, /options failed/],
    ["failed-build-start", failingBuildStart, /buildStart failed/],
  ] as const) {
    t.test(`plugin-reuse/${name}`, async () => {
      const plugin = dts();
      await assert.rejects(rollup({ input: inputs[0], plugins: [plugin, failingPlugin] }), error);

      // the plugin releases its programs and the cached resources of the backend together
      const { releaseCaches } = backend;
      let releases = 0;
      backend.releaseCaches = () => {
        releases++;
        releaseCaches();
      };
      try {
        await build(plugin, inputs[0]!);
      } finally {
        backend.releaseCaches = releaseCaches;
      }
      assert.strictEqual(releases, 1, "the programs of the build were not released");
    });
  }
};
