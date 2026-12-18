// @ts-check
/** @type {import('../../testcases').Meta} */
export default {
  options: {},
  rollupOptions: {},
  // declaration diagnostics fail the build on all TypeScript versions, although the TypeScript 7.1+
  // API does not skip the declaration emit because of them
  expectedErrorIncludes: ["declaration-emit-error/index.ts(1,14): error TS4094:"],
};
