// @ts-check
/** @type {import('../../testcases').Meta} */
export default {
  options: {
    // the `tsconfig.json` form of enum options, the only form available with TypeScript 7;
    // values that every supported TypeScript version knows. Only TypeScript 7 converts `lib` names,
    // earlier versions load no library for them, which the declarations here do not depend on
    compilerOptions: {
      target: "es2020",
      module: "esnext",
      lib: ["es2020"],
    },
  },
};
