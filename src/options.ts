import type * as ts6 from "@typescript/typescript6";
import { backend } from "./typescript/index.js";

/**
 * `ts.CompilerOptions` of TypeScript 4.5 - 6.x, with enum-valued options also accepted in the
 * `tsconfig.json` form, e.g. `module: "nodenext"`.
 *
 * The type is read off `ts.createProgram()` rather than named, because the `typescript` package of
 * TypeScript 7 exports no API types and naming it would fail type checks of the published
 * declarations without `skipLibCheck`. With TypeScript 7, any object is accepted.
 */
type CompilerOptions = typeof ts6 extends {
  createProgram(rootNames: readonly string[], options: infer O, ...rest: any[]): any;
}
  ? { [K in keyof O]: Exclude<O[K], undefined> extends number ? O[K] | string : O[K] }
  : { [option: string]: any };

export interface Options {
  /**
   * The plugin will by default flag *all* external libraries as `external`
   * (unless specified through includeExternal), and thus prevent them from be bundled.
   * If you set the `respectExternal` option to `true`, the plugin will not do
   * any default classification, but rather use the `external` option as
   * configured via rollup.
   */
  respectExternal?: boolean;
  /**
   * A list of external modules to include types from.
   */
  includeExternal?: Array<string>;
  /**
   * In case you want to use TypeScript path-mapping feature, using the
   * `baseUrl` and `paths` properties, you can pass in `compilerOptions`.
   *
   * Options can be given as in `tsconfig.json`, e.g. `{ module: "nodenext" }`, which is required
   * with TypeScript 7, whose `typescript` package exports no enums.
   */
  compilerOptions?: CompilerOptions;
  /**
   * Path to tsconfig.json, by default, will try to load 'tsconfig.json'
   */
  tsconfig?: string;
  /**
   * Enable detailed sourcemaps for Go-to-Definition support.
   * When true: loads `.d.ts.map` files for `.d.ts` inputs and captures
   * TypeScript's `declarationMap` for `.ts` inputs, enabling navigation
   * to original source files.
   */
  sourcemap?: boolean;
}

function convertCompilerOptions(compilerOptions: CompilerOptions | undefined): ts6.CompilerOptions {
  if (!compilerOptions) {
    return {};
  }
  const { options, errors, warnings } = backend.convertCompilerOptions(compilerOptions, process.cwd());
  if (errors) {
    throw new Error(`rollup-plugin-dts: invalid \`compilerOptions\`:\n${errors}`);
  }
  if (warnings) {
    console.warn(`rollup-plugin-dts: \`compilerOptions\` values passed on unchanged:\n${warnings}`);
  }
  return options;
}

export function resolveDefaultOptions(options: Options) {
  return {
    ...options,
    compilerOptions: convertCompilerOptions(options.compilerOptions),
    respectExternal: options.respectExternal ?? false,
    includeExternal: options.includeExternal ?? [],
    sourcemap: options.sourcemap ?? false,
  };
}

export type ResolvedOptions = ReturnType<typeof resolveDefaultOptions>;
