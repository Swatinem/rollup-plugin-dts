// @ts-check
import * as url from "url";
import * as path from "path";

const __filename = url.fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// `paths` with absolute targets and no `baseUrl`
const compilerOptions = {
  paths: { "components/*": [path.join(__dirname, "foo/bar/*").split(path.sep).join("/")] },
};

/** @type {import('../../testcases').Meta} */
export default {
  options: { compilerOptions },
  rollupOptions: {},
};
