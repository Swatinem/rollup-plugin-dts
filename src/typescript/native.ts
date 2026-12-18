import * as fs from "node:fs";
import * as path from "node:path";
// Types only: at runtime, these modules are loaded from the user's `typescript` package (see ./index.ts).
import type * as ts from "typescript/ast";
import type * as Fs from "typescript/fs";
import type * as Sync from "typescript/sync";
import {
  AST_MEMBERS,
  type AstApi,
  type AstMember,
  type Backend,
  type CompilerOptions,
  type DtsProgram,
  type ReferenceCounter,
  type ResolvedModule,
  mergeConvertedOptions,
  splitJsonCompilerOptions,
  toResolvedModule,
} from "./backend.js";

export interface NativeModules {
  version: string;
  ast: typeof ts;
  sync: typeof Sync;
  fs: typeof Fs;
}

const JS_EXTENSIONS = /\.[cm]?jsx?$/;

// "The 'files' list in config file '{0}' is empty."
const NO_INPUT_FILES_ERROR = 18002;
// "Unknown compiler option '{0}'."
const UNKNOWN_OPTION_ERROR = 5023;

// The JSON keys that TypeScript 6 exports under an alias, e.g. `class`, because they cannot name a
// variable. This is exactly its list, which does not include `await`, for example.
const RESERVED_WORDS = new Set(
  (
    "break case catch class const continue debugger default delete do else enum export extends false " +
    "finally for function if implements import in instanceof interface let new null package private " +
    "protected public return static super switch this throw true try typeof var void while with yield"
  ).split(" "),
);

/** The code of a TypeScript module that exports the value of a JSON module, see `emitJsonDeclaration` */
function createJsonModule(json: string, keys: readonly string[], primitiveType?: string) {
  // `_exports` is what TypeScript 6 calls the value, unless that is one of the keys
  let holder = "_exports";
  while (keys.includes(holder)) holder = `_${holder}`;
  // like TypeScript 6, a primitive value gets its primitive type, e.g. `number` rather than `42`
  const code = [primitiveType ? `declare const ${holder}: ${primitiveType};` : `const ${holder} = ${json.trim() || "{}"};`];
  if (keys.length && keys.every((key) => /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u.test(key))) {
    const names = new Set(keys);
    for (const key of keys) {
      const value = `${holder}[${JSON.stringify(key)}]`;
      if (!RESERVED_WORDS.has(key)) {
        code.push(`export let ${key} = ${value};`);
        continue;
      }
      // like TypeScript 6, e.g. `declare let _class: number; export { _class as class };`
      let alias = `_${key}`;
      while (names.has(alias)) alias = `_${alias}`;
      names.add(alias);
      code.push(`let ${alias} = ${value};`, `export { ${alias} as ${key} };`);
    }
  } else {
    code.push(`export = ${holder};`);
  }
  return code.join("\n") + "\n";
}

function createAstApi(ast: typeof ts): AstApi {
  const { SyntaxKind } = ast;
  const members = Object.fromEntries(AST_MEMBERS.map((name) => [name, ast[name]]));

  return {
    ...(members as Pick<AstApi, AstMember>),

    forEachChild: (node, callback) => node.forEachChild(callback),

    // There is no `NodeFlags.GlobalAugmentation`. `global` is the only module name that is
    // written without a preceding `module` or `namespace` keyword.
    isGlobalAugmentation: (node) =>
      ast.isIdentifier(node.name) &&
      node.name.text === "global" &&
      !node.getChildren().some((child) => child.kind === SyntaxKind.ModuleKeyword || child.kind === SyntaxKind.NamespaceKeyword),

    // `TypeParameterDeclaration.default` was renamed to `defaultType`
    getTypeParameterDefault: (node) => node.defaultType,

    // `ImportClause.isTypeOnly` was replaced by `phaseModifier`
    isTypeOnlyImportClause: (node) => node.phaseModifier === SyntaxKind.TypeKeyword,

    // `SourceFile.getLineEndOfPosition` of TypeScript 6
    getLineEndOfPosition(sourceFile, position) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(position);
      const lineStarts = sourceFile.getLineStarts();
      const lastCharPos = line + 1 >= lineStarts.length ? sourceFile.getEnd() : lineStarts[line + 1]! - 1;
      const fullText = sourceFile.getFullText();
      return fullText[lastCharPos] === "\n" && fullText[lastCharPos - 1] === "\r" ? lastCharPos - 1 : lastCharPos;
    },
  };
}

/** Members of the TypeScript 7.1+ API that the plugin uses: those of the transform code and this backend */
const NATIVE_MEMBERS = {
  ast: [...AST_MEMBERS, "getTouchingPropertyName", "isExpressionStatement"],
  sync: ["API", "DiagnosticCategory", "formatDiagnostics"],
  fs: ["createFileSystem", "createFileSystemLayer"],
} as const satisfies { ast: ReadonlyArray<keyof typeof ts>; sync: ReadonlyArray<keyof typeof Sync>; fs: ReadonlyArray<keyof typeof Fs> };

/** Fails early, with a clear error, if a future version of the API no longer provides a member */
function assertNativeMembers(modules: NativeModules) {
  for (const [module, names] of Object.entries(NATIVE_MEMBERS)) {
    for (const name of names) {
      if ((modules[module as keyof typeof NATIVE_MEMBERS] as Record<string, unknown>)[name] === undefined) {
        throw new Error(
          `rollup-plugin-dts does not support typescript@${modules.version}: its API does not provide \`${name}\`.`,
        );
      }
    }
  }
}

/**
 * Backend for the compiler API of TypeScript 7.1+, which runs the compiler in a separate process:
 * parsing, programs, module resolution and config parsing are requests to that process, while the
 * syntax trees it returns are local objects.
 */
export function createNativeBackend(modules: NativeModules): Backend {
  assertNativeMembers(modules);
  const { sync, fs: syncFs, version } = modules;

  // One compiler process serves all builds in this Node.js process. It is started on first use,
  // and does not keep Node.js alive.
  let instance: Sync.API | undefined;
  // set once the compiler process has exited: its objects are gone, and the file descriptors of its
  // pipes may already belong to files or sockets opened since, so no request may be sent to it again
  let exited: Error | undefined;
  function api() {
    if (exited) {
      throw exited;
    }
    return (instance ??= new sync.API({ cwd: process.cwd() }));
  }

  /** Requests fail with these errors once the compiler process has exited, e.g. because it crashed */
  function isProcessExitError(error: unknown) {
    return (
      error instanceof Error &&
      (["EPIPE", "EBADF", "ECONNRESET"].includes((error as NodeJS.ErrnoException).code ?? "") ||
        // when the process exits while a request is waiting for its response
        error.message.startsWith("Unexpected EOF while reading from child process"))
    );
  }

  function processExited(cause: unknown) {
    exited ??= new Error(
      "rollup-plugin-dts: the TypeScript compiler process exited unexpectedly. Restart Rollup to start a new one.",
      { cause },
    );
    return exited;
  }

  /**
   * Wraps a function that makes requests to the compiler process, so that once the process has
   * exited, it fails with a clear error and sends no more requests
   */
  function guard<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
    return (...args: Args): Result => {
      if (exited) {
        throw exited;
      }
      try {
        return fn(...args);
      } catch (error) {
        throw isProcessExitError(error) ? processExited(error) : error;
      }
    };
  }

  /** Releases a remote object, which is gone anyway if its compiler process has exited */
  function release(dispose: () => void) {
    if (exited) {
      return;
    }
    try {
      dispose();
    } catch (error) {
      if (!isProcessExitError(error)) {
        throw error;
      }
      processExited(error);
    }
  }

  function fileExists(fileName: string) {
    try {
      return fs.statSync(fileName).isFile();
    } catch {
      return false;
    }
  }

  function formatErrors(diagnostics: readonly Sync.Diagnostic[]) {
    return diagnostics.length ? sync.formatDiagnostics(diagnostics, api()) : undefined;
  }

  // The API accepts compiler options with the enum values of TypeScript 7, which is what the plugin
  // passes around with this backend (see `convertCompilerOptions`). A string where it expects an
  // enum value crashes the compiler process.
  function toRawOptions(options: CompilerOptions) {
    return options as Sync.RawCompilerOptions;
  }

  /**
   * The top-level keys of a JSON module, read from its syntax tree rather than with `JSON.parse()`,
   * since the compiler also accepts comments and trailing commas in JSON files, as TypeScript 6 does.
   */
  function getJsonKeys(expression: ts.Expression | undefined) {
    const { ast } = modules;
    if (!expression || !ast.isObjectLiteralExpression(expression)) {
      return [];
    }
    const keys = new Set<string>();
    for (const property of expression.properties) {
      if (ast.isPropertyAssignment(property) && ast.isStringLiteral(property.name)) {
        keys.add(property.name.text);
      }
    }
    return [...keys];
  }

  function getJsonValue(sourceFile: ts.SourceFile) {
    const [statement] = sourceFile.statements;
    return statement && modules.ast.isExpressionStatement(statement) ? statement.expression : undefined;
  }

  /** The type of a JSON module whose value is a primitive, e.g. `number` for `42` */
  function getJsonPrimitiveType(expression: ts.Expression | undefined) {
    const { SyntaxKind } = modules.ast;
    switch (expression?.kind) {
      case SyntaxKind.NumericLiteral:
      case SyntaxKind.PrefixUnaryExpression:
        return "number";
      case SyntaxKind.StringLiteral:
        return "string";
      case SyntaxKind.TrueKeyword:
      case SyntaxKind.FalseKeyword:
        return "boolean";
      case SyntaxKind.NullKeyword:
        return "null";
      default:
        return undefined;
    }
  }

  /**
   * Generates the declarations of a JSON module, which TypeScript 7 does not, from a virtual module
   * next to it that exports the same values. Like TypeScript 6, an object whose keys are all
   * identifiers gets a named export per key, and any other value is assigned with `export =`.
   */
  function emitJsonDeclaration(sourceFile: ts.SourceFile, options: CompilerOptions) {
    const fileName = `${sourceFile.fileName}.ts`;
    const value = getJsonValue(sourceFile);
    const code = createJsonModule(sourceFile.text, getJsonKeys(value), getJsonPrimitiveType(value));
    const snapshot = api().createSnapshot({
      fileSystem: syncFs.createFileSystemLayer([[fileName, code]]),
      // the module needs no `@types` packages, so none are loaded
      createPrograms: [
        { rootFiles: [fileName], compilerOptions: toRawOptions({ ...options, declarationMap: false, types: [] }) },
      ],
    });
    try {
      const { outputFiles } = snapshot.operation.createdPrograms[0]!.getDeclarationEmit([fileName]);
      const output = [...outputFiles].find(([outputName]) => !outputName.endsWith(".map"))?.[1].text;
      if (!output?.trim()) {
        throw new Error(`rollup-plugin-dts failed to generate declarations for ${sourceFile.fileName}`);
      }
      return output;
    } finally {
      release(() => snapshot.dispose());
    }
  }

  function createProgram(rootNames: readonly string[], options: CompilerOptions): DtsProgram {
    const program = api().createProgram(rootNames, toRawOptions(options));
    // every lookup is a request to the compiler process, and a program never changes
    const sourceFiles = new Map<string, ts.SourceFile | undefined>();
    let sourceFileNames: readonly string[] | undefined;

    return {
      getRootFileNames: () => rootNames,
      getSourceFile: guard((fileName: string) => {
        if (!sourceFiles.has(fileName)) {
          sourceFiles.set(fileName, program.getSourceFile(fileName));
        }
        return sourceFiles.get(fileName);
      }),
      getSourceFileNames: guard(() => (sourceFileNames ??= program.getSourceFileNames())),
      isSourceFileFromExternalLibrary: guard((sourceFile: ts.SourceFile) =>
        program.isSourceFileFromExternalLibrary(sourceFile),
      ),
      emitDeclaration: guard((sourceFile: ts.SourceFile) => {
        // like the `forceDtsEmit` of TypeScript 6, this ignores the `noEmit`, `declaration` and
        // `noEmitOnError` options
        const { diagnostics, outputFiles } = program.getDeclarationEmit([sourceFile.fileName]);
        let text: string | undefined;
        let map: string | undefined;
        for (const [fileName, file] of outputFiles) {
          if (fileName.endsWith(".map")) {
            map = file.text;
          } else {
            text = file.text;
          }
        }
        // TypeScript 6 synthesizes declarations for JSON modules, TypeScript 7 emits an empty file
        if (sourceFile.fileName.endsWith(".json") && !text?.trim()) {
          return { text: emitJsonDeclaration(sourceFile, options), map: undefined, errors: undefined };
        }
        // TypeScript 6 skips the emit because of declaration errors, whatever `noEmitOnError` is set to
        const errors = formatErrors(diagnostics.filter((diag) => diag.category === sync.DiagnosticCategory.Error));
        return { text, map, errors };
      }),
      dispose: () => release(() => program.dispose()),
    };
  }

  // creating a module resolver is a request to the compiler process, so reuse one per distinct
  // set of compiler options. Most lookups pass the same options object, which saves serializing it.
  const moduleResolvers = new Map<string, Sync.ModuleResolver>();
  let resolversByOptions = new WeakMap<CompilerOptions, Sync.ModuleResolver>();

  function resolve(moduleName: string, containingDirectory: string, options: CompilerOptions) {
    let resolver = resolversByOptions.get(options);
    if (!resolver) {
      const key = JSON.stringify(options);
      resolver = moduleResolvers.get(key);
      if (!resolver) {
        resolver = api().createModuleResolver(toRawOptions(options));
        moduleResolvers.set(key, resolver);
      }
      resolversByOptions.set(options, resolver);
    }
    return resolver.resolveModuleName(moduleName, containingDirectory).resolvedModule;
  }

  function resolveModuleName(moduleName: string, containingFile: string, options: CompilerOptions): ResolvedModule | undefined {
    const containingDirectory = path.dirname(containingFile);
    let resolvedModule = resolve(moduleName, containingDirectory, options);

    // TypeScript 7 removed the `node10` module resolution that the classic backend defaults to,
    // and its remaining modes resolve `./utils` to a `utils.js` without declarations even when a
    // `utils/index.d.ts` exists. Unless the module resolution is configured explicitly, keep the
    // `node10` behavior: prefer the declarations of the directory, unless `allowJs` is set, in
    // which case `node10` picks the JavaScript file instead.
    if (
      options.moduleResolution === undefined &&
      !options.allowJs &&
      resolvedModule &&
      !resolvedModule.isExternalLibraryImport &&
      JS_EXTENSIONS.test(resolvedModule.resolvedFileName) &&
      !JS_EXTENSIONS.test(moduleName)
    ) {
      const directoryModule = resolve(`${moduleName.replace(/\/$/, "")}/index`, containingDirectory, options);
      if (directoryModule && !JS_EXTENSIONS.test(directoryModule.resolvedFileName)) {
        resolvedModule = directoryModule;
      }
    }

    return toResolvedModule(resolvedModule);
  }

  function createReferenceCounter(code: string): ReferenceCounter {
    // a virtual file system that contains nothing but the code to analyze
    const fileName = "/index.d.ts";
    const snapshot = api().createSnapshot({
      fileSystem: syncFs.createFileSystem([[fileName, code]]),
      createPrograms: [
        { rootFiles: [fileName], compilerOptions: { noLib: true, noResolve: true, skipLibCheck: true, types: [] } },
      ],
    });
    let sourceFile: ts.SourceFile;
    let languageService: Sync.LanguageService;
    try {
      const program = snapshot.operation.createdPrograms[0]!;
      sourceFile = program.getSourceFile(fileName)!;
      ({ languageService } = program.getProject());
    } catch (error) {
      release(() => snapshot.dispose());
      throw error;
    }

    return {
      count: guard((identifier: ts.Identifier) => {
        // `identifier` belongs to a tree parsed separately from the code, so find the matching node
        // in the program; this is the same node lookup as `findReferences` of TypeScript 6
        const position = identifier.getStart();
        const node = modules.ast.getTouchingPropertyName(sourceFile, position);
        const referencedSymbols = languageService.getReferencedSymbolsForNode(node, position);
        return referencedSymbols.reduce((total, symbol) => total + symbol.references.length, 0);
      }),
      dispose: () => release(() => snapshot.dispose()),
    };
  }

  return {
    version,
    ast: createAstApi(modules.ast),

    parse: guard((fileName: string, code: string) => {
      // the syntax tree is fully transferred to this process, so the remote copy can be released
      const retained = api().createSourceFile(fileName, code);
      retained.dispose();
      return retained.sourceFile;
    }),
    fileExists,

    findConfigFile(directory) {
      for (;;) {
        const configPath = path.join(directory, "tsconfig.json");
        if (fileExists(configPath)) {
          return configPath;
        }
        const parent = path.dirname(directory);
        if (parent === directory) {
          return undefined;
        }
        directory = parent;
      }
    },
    parseConfigFile: guard((configPath: string) => {
      const { config, error } = api().readConfigFile(configPath);
      if (error) {
        return { error: formatErrors([error as Sync.Diagnostic])! };
      }
      const { fileNames, options, errors } = api().parseJsonConfigFileContent(config, {
        configDirectory: path.dirname(configPath),
      });
      return { fileNames, options: options as CompilerOptions, errors: formatErrors(errors) };
    }),

    convertCompilerOptions: guard((compilerOptions: Readonly<Record<string, unknown>>, basePath: string) => {
      const { json, rest } = splitJsonCompilerOptions(compilerOptions);
      let options = rest;
      let errors: string | undefined;
      if (Object.keys(json).length) {
        // An empty `files` list avoids reading the file system; its error is filtered out below.
        const parsed = api().parseJsonConfigFileContent(
          { compilerOptions: json, files: [] },
          { configDirectory: basePath },
        );
        // Options the parser does not know, such as `pathsBasePath` in options returned by
        // `parseJsonConfigFileContent()`, or options of a newer TypeScript, are passed on unchanged,
        // as with TypeScript 4.5 - 6.x. The compiler process accepts them.
        const unknown = Object.fromEntries(Object.entries(json).filter(([name]) => !(name in parsed.options)));
        options = mergeConvertedOptions({ ...rest, ...unknown } as CompilerOptions, parsed.options as CompilerOptions);
        errors = formatErrors(
          parsed.errors.filter((diag) => diag.code !== NO_INPUT_FILES_ERROR && diag.code !== UNKNOWN_OPTION_ERROR),
        );
      }
      // TypeScript 7 resolves `paths` targets against `pathsBasePath` and ignores `baseUrl`, which
      // TypeScript 6 resolves them against instead. `parseJsonConfigFileContent` can't convert it:
      // it always sets `pathsBasePath` to the config directory. Without `baseUrl`, `pathsBasePath`
      // stays unset, so that a tsconfig's own value is kept when the options are merged with it, as
      // with TypeScript 6, and the compiler process otherwise uses its working directory. The field
      // is no longer in the `RawCompilerOptions` type of 7.1.2, but the compiler still reads it.
      if (options.paths && options.baseUrl !== undefined && options.pathsBasePath === undefined) {
        options = { ...options, pathsBasePath: options.baseUrl };
      }
      return { options, errors, warnings: undefined };
    }),

    createProgram: guard(createProgram),
    resolveModuleName: guard(resolveModuleName),
    createReferenceCounter: guard(createReferenceCounter),

    releaseCaches() {
      // every resolution looks up its resolver again, so releasing them is safe even while
      // builds of other plugin instances are running
      for (const resolver of moduleResolvers.values()) {
        release(() => resolver.dispose());
      }
      moduleResolvers.clear();
      resolversByOptions = new WeakMap();
    },
  };
}
