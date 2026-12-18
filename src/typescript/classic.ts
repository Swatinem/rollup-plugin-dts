import * as path from "node:path";
import type * as ts from "typescript/ast";
import type ts6 from "@typescript/typescript6";
import {
  AST_MEMBERS,
  CLASSIC_AST_NAMES,
  type AstApi,
  type AstMember,
  type Backend,
  type DtsProgram,
  type ReferenceCounter,
  splitJsonCompilerOptions,
  toResolvedModule,
} from "./backend.js";

// The plugin is typed against the TypeScript 7 AST, which classic nodes match closely enough (see
// ./backend.ts). These convert between the two at the boundary of the classic API.
function toAst(sourceFile: ts6.SourceFile) {
  return sourceFile as unknown as ts.SourceFile;
}
function fromAst<T extends ts6.Node>(node: ts.Node) {
  return node as unknown as T;
}

/**
 * Backend for the classic compiler API of TypeScript 4.5 - 6.x, which TypeScript 7.0 users get
 * from the `@typescript/typescript6` compatibility package.
 */
export function createClassicBackend(typescript: typeof ts6): Backend {
  const formatHost: ts6.FormatDiagnosticsHost = {
    getCurrentDirectory: () => typescript.sys.getCurrentDirectory(),
    getNewLine: () => typescript.sys.newLine,
    getCanonicalFileName: typescript.sys.useCaseSensitiveFileNames ? (f) => f : (f) => f.toLowerCase(),
  };
  const formatErrors = (diagnostics: readonly ts6.Diagnostic[]) =>
    diagnostics.length ? typescript.formatDiagnostics(diagnostics, formatHost) : undefined;

  // Only enum-valued options differ between the `tsconfig.json` form and the API form, so other
  // values, including options this TypeScript version does not know, are passed on unchanged, as
  // before the `tsconfig.json` form was supported. `optionDeclarations` is internal, but present in
  // every version of the frozen classic API; without it, all strings are converted.
  const optionDeclarations = (typescript as { optionDeclarations?: ReadonlyArray<{ name: string; type: unknown }> })
    .optionDeclarations;
  const enumOptions =
    optionDeclarations && new Set(optionDeclarations.filter((o) => o.type instanceof Map).map((o) => o.name));
  const isEnumOption = (name: string) => !enumOptions || enumOptions.has(name);

  const members = Object.fromEntries(
    AST_MEMBERS.map((name) => {
      const classicName = (CLASSIC_AST_NAMES as Partial<Record<AstMember, keyof typeof ts6>>)[name] ?? name;
      return [name, typescript[classicName as keyof typeof ts6]];
    }),
  );
  const ast: AstApi = {
    ...(members as unknown as Pick<AstApi, AstMember>),
    // the classic nodes are typed as `ts6.Node`, but are the same objects at runtime
    forEachChild: typescript.forEachChild as unknown as AstApi["forEachChild"],
    isGlobalAugmentation: (node) => Boolean(node.flags & typescript.NodeFlags.GlobalAugmentation),
    getTypeParameterDefault: (node) => fromAst<ts6.TypeParameterDeclaration>(node).default as unknown as ts.TypeNode | undefined,
    isTypeOnlyImportClause: (node) => fromAst<ts6.ImportClause>(node).isTypeOnly,
    getLineEndOfPosition: (sourceFile, position) => fromAst<ts6.SourceFile>(sourceFile).getLineEndOfPosition(position),
  };

  function createProgram(rootNames: readonly string[], options: ts6.CompilerOptions): DtsProgram {
    const program = typescript.createProgram(rootNames, options, typescript.createCompilerHost(options, true));
    // a program never changes
    let sourceFileNames: readonly string[] | undefined;
    return {
      getRootFileNames: () => program.getRootFileNames(),
      getSourceFile: (fileName) => {
        const sourceFile = program.getSourceFile(fileName);
        return sourceFile && toAst(sourceFile);
      },
      getSourceFileNames: () => (sourceFileNames ??= program.getSourceFiles().map((sourceFile) => sourceFile.fileName)),
      isSourceFileFromExternalLibrary: (sourceFile) => program.isSourceFileFromExternalLibrary(fromAst(sourceFile)),
      emitDeclaration(sourceFile) {
        // capture both the .d.ts and the .d.ts.map file
        let text: string | undefined;
        let map: string | undefined;

        const { emitSkipped, diagnostics } = program.emit(
          fromAst(sourceFile),
          (emitFileName, emitText) => {
            if (emitFileName.endsWith(".map")) {
              map = emitText;
            } else {
              text = emitText;
            }
          },
          undefined, // cancellationToken
          true, // emitOnlyDtsFiles
          undefined, // customTransformers
          // @ts-ignore This is a private API for workers, should be safe to use as TypeScript Playground has used it for a long time.
          true, // forceDtsEmit
        );
        const errors = emitSkipped
          ? formatErrors(diagnostics.filter((diag) => diag.category === typescript.DiagnosticCategory.Error))
          : undefined;
        return { text, map, errors };
      },
      // programs are garbage-collected
      dispose() {},
    };
  }

  function createReferenceCounter(code: string): ReferenceCounter {
    const fileName = "index.d.ts";
    const serviceHost: ts6.LanguageServiceHost = {
      getCompilationSettings: () => ({
        noEmit: true,
        noResolve: true,
        skipLibCheck: true,
        declaration: false,
        checkJs: false,
        declarationMap: false,
        target: typescript.ScriptTarget.ESNext,
      }),
      getScriptFileNames: () => [fileName],
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) => (name === fileName ? typescript.ScriptSnapshot.fromString(code) : undefined),
      getCurrentDirectory: () => "",
      getDefaultLibFileName: () => "",
      fileExists: (name) => name === fileName,
      readFile: (name) => (name === fileName ? code : undefined),
    };
    const service = typescript.createLanguageService(
      serviceHost,
      typescript.createDocumentRegistry(undefined, ""),
      typescript.LanguageServiceMode.PartialSemantic,
    );

    return {
      count(identifier) {
        const referencedSymbols = service.findReferences(fileName, fromAst(identifier).getStart());
        if (!referencedSymbols?.length) {
          return 0;
        }
        return referencedSymbols.reduce((total, symbol) => total + symbol.references.length, 0);
      },
      dispose: () => service.dispose(),
    };
  }

  return {
    version: typescript.version,
    ast,

    parse: (fileName, code) => toAst(typescript.createSourceFile(fileName, code, typescript.ScriptTarget.Latest, true)),
    fileExists: (fileName) => typescript.sys.fileExists(fileName),

    findConfigFile: (directory) => typescript.findConfigFile(directory, typescript.sys.fileExists),
    parseConfigFile(configPath) {
      const { config, error } = typescript.readConfigFile(configPath, typescript.sys.readFile);
      if (error) {
        return { error: typescript.formatDiagnostic(error, formatHost) };
      }
      const { fileNames, options, errors } = typescript.parseJsonConfigFileContent(
        config,
        typescript.sys,
        path.dirname(configPath),
      );
      return {
        fileNames,
        options,
        errors: formatErrors(errors),
      };
    },

    convertCompilerOptions(compilerOptions, basePath) {
      // Before the `tsconfig.json` form was supported, options reached the compiler as they were
      // given, so only the values that crashed it are converted. `lib` is still passed on as given:
      // the API expects file names such as `lib.es2020.d.ts` there, so a name such as `es2020`
      // loads no library, but resolving it would change the declarations of existing projects.
      const { json, rest } = splitJsonCompilerOptions(compilerOptions, (name) => name !== "lib" && isEnumOption(name));
      if (!Object.keys(json).length) {
        return { options: rest, errors: undefined, warnings: undefined };
      }
      const { options, errors } = typescript.convertCompilerOptionsFromJson(json, basePath);
      // Values this version does not know, e.g. `moduleResolution: "bundler"` with TypeScript 4.5,
      // are passed on unchanged, as before, and the compiler ignores them. The warning names them.
      const unconverted = Object.fromEntries(Object.entries(json).filter(([name]) => options[name] === undefined));
      return {
        options: { ...rest, ...options, ...unconverted } as ts6.CompilerOptions,
        errors: undefined,
        warnings: formatErrors(errors),
      };
    },

    createProgram,

    resolveModuleName(moduleName, containingFile, options) {
      const { resolvedModule } = typescript.resolveModuleName(
        moduleName,
        containingFile,
        {
          // Default moduleResolution to node10 if not explicitly set. TS6 changed
          // the default from node10 to bundler, and bundler resolution picks .js
          // files over directories with .d.ts index files, breaking .d.ts bundling.
          // The native backend keeps this behavior without node10, see native.ts.
          moduleResolution: typescript.ModuleResolutionKind.Node10,
          ...options,
        },
        typescript.sys,
      );
      return toResolvedModule(resolvedModule);
    },

    createReferenceCounter,
    // nothing is cached
    releaseCaches() {},
  };
}
