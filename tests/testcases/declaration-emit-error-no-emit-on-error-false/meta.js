// @ts-check
/** @type {import('../../testcases').Meta} */
export default {
  // TypeScript 6 skips the declaration emit because of declaration errors even without `noEmitOnError`
  options: { compilerOptions: { noEmitOnError: false } },
  rollupOptions: {},
  expectedErrorIncludes: ["declaration-emit-error-no-emit-on-error-false/index.ts(1,14): error TS4094:"],
};
