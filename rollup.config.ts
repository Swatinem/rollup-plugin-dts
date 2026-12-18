import * as fs from "node:fs";
import type { RollupWatchOptions } from "rollup";
import dts from "./src/index.js";

const pkg = JSON.parse(fs.readFileSync("./package.json", { encoding: "utf-8" }));
const external = ["node:module", "node:path", "node:fs", "node:fs/promises", "rollup", "@babel/code-frame", "magic-string", "@jridgewell/remapping", "@jridgewell/sourcemap-codec", "convert-source-map"];

// The source is typed with the classic API of TypeScript 6 from `@typescript/typescript6`, since this
// repository's `typescript` is TypeScript 7. The published types refer to the user's `typescript`.
const publicTypePaths = { "@typescript/typescript6": "typescript" };

const config: Array<RollupWatchOptions> = [
  {
    input: "./.build/src/index.js",
    output: [
      { file: pkg.exports.import, format: "es" },
      { file: pkg.exports.require, format: "commonjs", exports: "named" },
    ],
    external,
  },
  {
    input: "./.build/src/index.d.ts",
    output: [
      { file: pkg.exports.import.replace(/\.mjs$/, ".d.mts"), paths: publicTypePaths },
      { file: pkg.exports.require.replace(/\.cjs$/, ".d.cts"), paths: publicTypePaths },
    ],
    plugins: [dts()],
  },
];

export default config;
