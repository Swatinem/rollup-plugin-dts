// @ts-check
import * as url from "url";
import * as path from "path";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));

/** @type {import('../../testcases').Meta} */
export default {
  options: {
    tsconfig: path.join(__dirname, "tsconfig.json"),
    compilerOptions: { paths: { "components/*": ["./foo/bar/*"] } },
  },
  rollupOptions: {},
};
