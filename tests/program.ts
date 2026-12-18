import * as assert from "assert";
import * as path from "path";
import { createPrograms } from "../src/program.js";
import { Harness } from "./utils.js";

export default (t: Harness) => {
  t.test("program/one-program-per-tsconfig", () => {
    const dir = path.resolve(process.cwd(), "tests/program-fixtures/subdirectory-entries");
    // `a/other.ts` reads the tsconfig from the cache that `a/index.ts` filled
    const input = ["a/index.ts", "a/other.ts", "b/index.ts"].map((file) => path.join(dir, file));
    // the second call reads the tsconfig from the cache for every entry, as a rebuild in watch mode does
    for (const build of ["first", "second"]) {
      const programs = createPrograms(input, {});
      assert.strictEqual(programs.length, 1, `${build} call: entry points sharing a tsconfig share a program`);
      assert.deepStrictEqual([...programs[0]!.getRootFileNames()].sort(), input);
    }
  });
};
