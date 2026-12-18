// @ts-check
import url from "url";
import path from "path";

/** @type {import('../../testcases').Meta} */
export default {
  // TypeScript <5.1 generates `declare const` instead of `declare let` for JSON modules (see import-json)
  tsVersion: "5.1",
  options: {
    tsconfig: path.resolve(url.fileURLToPath(new URL(".", import.meta.url)), "tsconfig.json"),
  },
  rollupOptions: {},
};
