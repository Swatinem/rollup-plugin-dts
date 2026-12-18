import compilerOptions from "./compiler-options.js";
import compilerProcess from "./compiler-process.js";
import downstream from "./downstream.js";
import nativeApi from "./native-api.js";
import pluginReuse from "./plugin-reuse.js";
import preprocess from "./preprocess.js";
import sourcemap from "./sourcemap.js";
import testcases from "./testcases.js";
import typescriptLoader from "./typescript-loader.js";
import { Harness } from "./utils.js";

main();

async function main() {
  const harness = new Harness();

  compilerOptions(harness);
  compilerProcess(harness);
  downstream(harness);
  nativeApi(harness);
  pluginReuse(harness);
  preprocess(harness);
  sourcemap(harness);
  testcases(harness);
  typescriptLoader(harness);

  const failures = await harness.run(process.argv);
  if (failures) {
    process.exit(1);
  }
}
