// @ts-check

/** @type {import('../../testcases').Meta} */
export default {
  options: {
    // options in the API form, as returned by `ts.parseJsonConfigFileContent()`, are passed on
    // unchanged, and can be mixed with the `tsconfig.json` form
    compilerOptions: {
      module: "esnext",
      lib: ["lib.es2020.d.ts", "dom"],
      // internal options in the API form, e.g. as returned by `parseJsonConfigFileContent()` of
      // TypeScript 7, and options that the installed TypeScript does not know, which the compiler
      // ignores
      configFilePath: "tsconfig.json",
      pathsBasePath: ".",
      someFutureOption: "value",
    },
  },
};
