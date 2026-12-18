import * as path from "node:path";
import type ts6 from "@typescript/typescript6";
import { ast, backend, type ParsedConfig } from "./typescript/index.js";
import { DTS_EXTENSIONS } from "./helpers.js";

const DEFAULT_OPTIONS: ts6.CompilerOptions = {
  // Ensure ".d.ts" modules are generated
  declaration: true,
  // Skip ".js" generation
  noEmit: false,
  emitDeclarationOnly: true,
  // Skip code generation when error occurs
  noEmitOnError: true,
  // Avoid extra work
  checkJs: false,
  declarationMap: false,
  skipLibCheck: true,
  // Ensure we can parse the latest code
  // (the backend's enum value, which differs from the `typescript` types the options are declared with)
  target: ast.ScriptTarget.ESNext as number as ts6.ScriptTarget,
  // Allows importing `*.json`
  resolveJsonModule: true,
};

const configByPath = new Map<string, ParsedConfig>();

const logCache = (...args: unknown[]) => (process.env.DTS_LOG_CACHE ? console.log("[cache]", ...args) : null);

/**
 * Caches the config for every path between two given paths.
 *
 * It starts from the first path and walks up the directory tree until it reaches the second path.
 */
function cacheConfig([fromPath, toPath]: [from: string, to: string], config: ParsedConfig) {
  logCache(fromPath);
  configByPath.set(fromPath, config);
  while (
    fromPath !== toPath &&
    // make sure we're not stuck in an infinite loop
    fromPath !== path.dirname(fromPath)
  ) {
    fromPath = path.dirname(fromPath);
    logCache("up", fromPath);
    if (configByPath.has(fromPath)) return logCache("has", fromPath);
    configByPath.set(fromPath, config);
  }
}

export function getCompilerOptions(
  input: string,
  overrideOptions: ts6.CompilerOptions,
  overrideConfigPath?: string,
  enableDeclarationMap?: boolean,
): { dtsFiles: Array<string>; dirName: string; compilerOptions: ts6.CompilerOptions } {
  const compilerOptions = {
    ...DEFAULT_OPTIONS,
    ...overrideOptions,
    // When plugin's sourcemap option is explicitly true, force declarationMap
    // regardless of user's compilerOptions setting.
    // When sourcemap is false/undefined, respect user's compilerOptions.declarationMap.
    ...(enableDeclarationMap === true && { declarationMap: true }),
  };
  let dirName = path.dirname(input);
  let dtsFiles: Array<string> = [];

  // if a custom config is provided we'll use that as the cache key since it will always be used
  const cacheKey = overrideConfigPath || dirName;
  if (!configByPath.has(cacheKey)) {
    logCache("miss", cacheKey);
    const configPath = overrideConfigPath
      ? path.resolve(process.cwd(), overrideConfigPath)
      : backend.findConfigFile(dirName);
    if (!configPath) {
      return { dtsFiles, dirName, compilerOptions };
    }
    const inputDirName = dirName;
    dirName = path.dirname(configPath);
    const configContents = backend.parseConfigFile(configPath);
    if ("error" in configContents) {
      console.error(configContents.error);
      return { dtsFiles, dirName, compilerOptions };
    }
    logCache("tsconfig", configContents.options);
    if (overrideConfigPath) {
      // if a custom config is provided, we always only use that one
      cacheConfig([overrideConfigPath, overrideConfigPath], configContents);
    } else {
      // cache the config for all directories between input and resolved config path
      cacheConfig([inputDirName, dirName], configContents);
    }
  } else {
    logCache("HIT", cacheKey);
  }
  const { fileNames, options, errors } = configByPath.get(cacheKey)!;

  dtsFiles = fileNames.filter((name) => DTS_EXTENSIONS.test(name));
  if (errors) {
    console.error(errors);
    return { dtsFiles, dirName, compilerOptions };
  }
  return {
    dtsFiles,
    dirName,
    compilerOptions: {
      ...options,
      ...compilerOptions,
    },
  };
}

export function createProgram(
  fileName: string,
  overrideOptions: ts6.CompilerOptions,
  tsconfig?: string,
  enableDeclarationMap?: boolean,
) {
  const { dtsFiles, compilerOptions } = getCompilerOptions(fileName, overrideOptions, tsconfig, enableDeclarationMap);
  return backend.createProgram([fileName].concat(Array.from(dtsFiles)), compilerOptions);
}

export function createPrograms(
  input: Array<string>,
  overrideOptions: ts6.CompilerOptions,
  tsconfig?: string,
  enableDeclarationMap?: boolean,
) {
  const programs = [];
  const dtsFiles: Set<string> = new Set();
  let inputs: Array<string> = [];
  let dirName = "";
  let compilerOptions: ts6.CompilerOptions = {};

  for (let main of input) {
    if (DTS_EXTENSIONS.test(main)) {
      continue;
    }

    main = path.resolve(main);
    const options = getCompilerOptions(main, overrideOptions, tsconfig, enableDeclarationMap);
    options.dtsFiles.forEach(dtsFiles.add, dtsFiles);

    if (!inputs.length) {
      inputs.push(main);
      ({ dirName, compilerOptions } = options);
      continue;
    }

    if (options.dirName === dirName) {
      inputs.push(main);
    } else {
      programs.push(backend.createProgram(inputs.concat(Array.from(dtsFiles)), compilerOptions));

      inputs = [main];
      ({ dirName, compilerOptions } = options);
    }
  }

  if (inputs.length) {
    programs.push(backend.createProgram(inputs.concat(Array.from(dtsFiles)), compilerOptions));
  }

  return programs;
}
