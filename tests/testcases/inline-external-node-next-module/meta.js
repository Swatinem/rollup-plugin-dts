// @ts-check
import ts6 from "@typescript/typescript6";
/** @type {import('../../testcases').Meta} */
export default {
  tsVersion: "4.7",
  options: {
    respectExternal: true,
    compilerOptions: {
      module: ts6.ModuleKind.Node16,
      moduleResolution: ts6.ModuleResolutionKind.Node16,
    },
  },
  rollupOptions: {},
};
