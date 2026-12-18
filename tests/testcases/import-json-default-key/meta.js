// @ts-check
import url from "url";
import path from "path";

/**
 * JSON keys that are reserved words, including `default`, are exported under an alias,
 * e.g. `export { _default as default }`, which must not clash with the default export.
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
