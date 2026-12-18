import * as assert from "assert";
import { type Options, resolveDefaultOptions } from "../src/options.js";
import { isTsVersionAtLeast } from "./fixture-helpers.js";
import { Harness } from "./utils.js";

// How `compilerOptions` given to the plugin reach the compiler. With TypeScript 4.5 - 6.x, they are
// passed on as they are, as before the `tsconfig.json` form was supported, except for values in that
// form which the compiler can't take, e.g. `module: "nodenext"`. With TypeScript 7.1+, whose API only
// takes enum values, they are converted.

const isNative = isTsVersionAtLeast("7.0");

function resolve(compilerOptions: Record<string, unknown>) {
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    return {
      options: resolveDefaultOptions({ compilerOptions: compilerOptions as Options["compilerOptions"] })
        .compilerOptions as Record<string, unknown>,
      warnings,
    };
  } finally {
    console.warn = warn;
  }
}

export default (t: Harness) => {
  t.test("compiler-options/enum-values", () => {
    const { options, warnings } = resolve({ module: "esnext", target: "es2020" });
    assert.strictEqual(typeof options.module, "number");
    assert.strictEqual(typeof options.target, "number");
    assert.deepStrictEqual(warnings, []);
  });

  t.test("compiler-options/lib", () => {
    const { options, warnings } = resolve({ lib: ["es2015", "lib.dom.d.ts"] });
    // TypeScript 4.5 - 6.x get the names as they are, which loads no library for `es2015`, as before
    assert.deepStrictEqual(options.lib, isNative ? ["lib.dom.d.ts", "lib.es2015.d.ts"] : ["es2015", "lib.dom.d.ts"]);
    assert.deepStrictEqual(warnings, []);
  });

  t.test("compiler-options/unknown-values", () => {
    const compilerOptions = { module: "esnext", moduleResolution: "not-a-resolution" };
    if (isNative) {
      // the compiler process of TypeScript 7 does not accept strings for enum values
      assert.throws(() => resolve(compilerOptions), /invalid `compilerOptions`[\s\S]*moduleResolution/);
      return;
    }
    const { options, warnings } = resolve(compilerOptions);
    assert.strictEqual(typeof options.module, "number");
    assert.strictEqual(options.moduleResolution, "not-a-resolution");
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0]!, /passed on unchanged[\s\S]*moduleResolution/);
  });
};
