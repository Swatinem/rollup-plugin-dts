// @ts-check
import url from "url";
import path from "path";

/**
 * A JSON module that shares its name with the module that imports it,
 * e.g. `index.ts` and `index.json`, must still be treated as JSON, and must not
 * drop the reference directives of the module that imports it (`baz.d.ts`).
 * TypeScript <5.1 generates `declare const` instead of `declare let`, see `import-json`.
 */
/** @type {import('../../testcases').Meta} */
export default {
  tsVersion: "5.1",
  options: {
    tsconfig: path.resolve(url.fileURLToPath(new URL(".", import.meta.url)), "../import-json/tsconfig.json"),
  },
  rollupOptions: {},
};
