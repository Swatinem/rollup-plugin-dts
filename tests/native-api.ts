import * as assert from "assert";
import { createRequire } from "module";
import { loadNativeModules } from "../src/typescript/index.js";
import { createNativeBackend, type NativeModules } from "../src/typescript/native.js";
import { Harness } from "./utils.js";

// The TypeScript 7.1+ backend checks that the API provides everything it uses when it is created, so
// that a future version without one of them fails with a clear error rather than in the middle of a
// build. The API is loaded from the `@typescript/native` alias, which keeps a TypeScript 7.1 install
// when the suite runs against an older `typescript`.

const require = createRequire(import.meta.url);

// copies of the modules, so that a test can delete members
function loadModules(): NativeModules {
  const { version, ast, sync, fs } = loadNativeModules(require("@typescript/native").version, "@typescript/native")!;
  return { version, ast: { ...ast }, sync: { ...sync }, fs: { ...fs } };
}

export default (t: Harness) => {
  t.test("native-api/complete", () => {
    createNativeBackend(loadModules());
  });

  for (const [module, name] of [
    ["ast", "isIdentifier"],
    ["ast", "getTouchingPropertyName"],
    ["sync", "formatDiagnostics"],
    ["fs", "createFileSystemLayer"],
  ] as const) {
    t.test(`native-api/missing-${name}`, () => {
      const modules = loadModules();
      delete (modules[module] as Record<string, unknown>)[name];
      assert.throws(
        () => createNativeBackend({ ...modules, version: "7.99.0" }),
        new Error(`rollup-plugin-dts does not support typescript@7.99.0: its API does not provide \`${name}\`.`),
      );
    });
  }
};
