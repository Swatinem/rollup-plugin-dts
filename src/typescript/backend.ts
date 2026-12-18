import type * as ts from "typescript/ast";
import type ts6 from "@typescript/typescript6";

/**
 * The AST helpers of the TypeScript API that the plugin uses, by name.
 *
 * The transform code is type-checked against the AST types of TypeScript 7 (`typescript/ast`),
 * while the frozen AST of TypeScript 4.5 - 6.x is covered by running the test suite against it.
 * The two ASTs have the same node shapes except for the differences that the helpers of
 * {@link AstCompat} paper over. Syntax kinds and flags have different numeric values in TypeScript
 * 6 and 7, so they must always be read from `ast` instead of a `typescript` package.
 *
 * Nodes of TypeScript 4.5 - 6.x do not have the methods of TypeScript 7 nodes that the classic API
 * only provides as functions, e.g. `node.forEachChild()`; use the helpers of `ast` instead.
 */
export const AST_MEMBERS = [
  "SyntaxKind",
  "NodeFlags",
  "ModifierFlags",
  "ScriptTarget",
  "canHaveModifiers",
  "getCombinedModifierFlags",
  "getLeadingCommentRanges",
  "getTrailingCommentRanges",
  "isArrayLiteralExpression",
  "isArrayTypeNode",
  "isCallExpression",
  "isCallSignatureDeclaration",
  "isClassDeclaration",
  "isComputedPropertyName",
  "isConditionalTypeNode",
  "isConstructSignatureDeclaration",
  "isConstructorDeclaration",
  "isEmptyStatement",
  "isEntityName",
  "isEnumDeclaration",
  "isExportAssignment",
  "isExportDeclaration",
  "isExpression",
  "isExternalModuleReference",
  "isFunctionDeclaration",
  "isFunctionOrConstructorTypeNode",
  "isGetAccessorDeclaration",
  "isIdentifier",
  "isImportDeclaration",
  "isImportEqualsDeclaration",
  "isImportTypeNode",
  "isIndexSignatureDeclaration",
  "isIndexedAccessTypeNode",
  "isInferTypeNode",
  "isInterfaceDeclaration",
  "isIntersectionTypeNode",
  "isLiteralExpression",
  "isLiteralTypeNode",
  "isMappedTypeNode",
  "isMethodDeclaration",
  "isMethodSignatureDeclaration",
  "isModuleBlock",
  "isModuleDeclaration",
  "isNamedExports",
  "isNamedImports",
  "isNamedTupleMember",
  "isNamespaceExport",
  "isNamespaceImport",
  "isObjectLiteralExpression",
  "isOptionalTypeNode",
  "isParenthesizedTypeNode",
  "isPrefixUnaryExpression",
  "isPrivateIdentifier",
  "isPropertyAccessExpression",
  "isPropertyAssignment",
  "isPropertyDeclaration",
  "isPropertySignatureDeclaration",
  "isRestTypeNode",
  "isReturnStatement",
  "isSetAccessorDeclaration",
  "isShorthandPropertyAssignment",
  "isStringLiteral",
  "isTemplateLiteralTypeNode",
  "isTupleTypeNode",
  "isTypeAliasDeclaration",
  "isTypeLiteralNode",
  "isTypeOperatorNode",
  "isTypePredicateNode",
  "isTypeQueryNode",
  "isTypeReferenceNode",
  "isUnionTypeNode",
  "isVariableStatement",
] as const satisfies ReadonlyArray<keyof typeof ts>;

export type AstMember = (typeof AST_MEMBERS)[number];

/** TypeScript 7 AST members whose name differs in the classic API, mapped to that name */
export const CLASSIC_AST_NAMES = {
  isMethodSignatureDeclaration: "isMethodSignature",
  isPropertySignatureDeclaration: "isPropertySignature",
} as const satisfies Partial<Record<AstMember, keyof typeof ts6>>;

/** Helpers for the parts of the AST that differ between TypeScript 4.5 - 6.x and 7 */
export interface AstCompat {
  /** Calls `callback` for each child of `node`, until it returns a truthy value */
  forEachChild<T>(node: ts.Node, callback: (node: ts.Node) => T | undefined): T | undefined;
  /** Whether `node` is a `declare global { }` augmentation */
  isGlobalAugmentation(node: ts.ModuleDeclaration): boolean;
  /** The default of a type parameter, e.g. `string` in `T = string` */
  getTypeParameterDefault(node: ts.TypeParameterDeclaration): ts.TypeNode | undefined;
  /** Whether the import clause is `type`-only, e.g. `import type { A } from "a"` */
  isTypeOnlyImportClause(node: ts.ImportClause): boolean;
  /** The position of the end of the line that contains `position`, excluding the line break */
  getLineEndOfPosition(sourceFile: ts.SourceFile, position: number): number;
}

export type AstApi = Pick<typeof ts, AstMember> & AstCompat;

export interface ResolvedModule {
  resolvedFileName: string;
  isExternalLibraryImport: boolean;
  /** The name of the package that contains the module, if any */
  packageName: string | undefined;
}

/** Maps a resolved module of either compiler API to {@link ResolvedModule} */
export function toResolvedModule(
  resolvedModule: { resolvedFileName: string; isExternalLibraryImport?: boolean; packageId?: { name: string } } | undefined,
): ResolvedModule | undefined {
  return (
    resolvedModule && {
      resolvedFileName: resolvedModule.resolvedFileName,
      isExternalLibraryImport: !!resolvedModule.isExternalLibraryImport,
      packageName: resolvedModule.packageId?.name,
    }
  );
}

export interface DeclarationOutput {
  /** The declaration text, or `undefined` if nothing was emitted */
  text: string | undefined;
  /** The declaration map text, if `declarationMap` is enabled */
  map: string | undefined;
  /** Formatted error diagnostics, if the emit was skipped because of errors */
  errors: string | undefined;
}

export interface DtsProgram {
  getRootFileNames(): readonly string[];
  getSourceFile(fileName: string): ts.SourceFile | undefined;
  getSourceFileNames(): readonly string[];
  isSourceFileFromExternalLibrary(sourceFile: ts.SourceFile): boolean;
  emitDeclaration(sourceFile: ts.SourceFile): DeclarationOutput;
  /** Releases the resources of the program; it must not be used afterwards */
  dispose(): void;
}

/**
 * Compiler options as the plugin passes them around. Options parsed from a `tsconfig.json` hold the
 * enum values of the active backend, which is why defaults must be read from `ast` as well.
 */
export type CompilerOptions = ts6.CompilerOptions;

export interface ParsedConfig {
  fileNames: readonly string[];
  options: CompilerOptions;
  /** Formatted error diagnostics of the config, if any */
  errors: string | undefined;
}

export interface ConvertedOptions {
  options: CompilerOptions;
  /** Formatted error diagnostics of the conversion, if any */
  errors: string | undefined;
  /** Formatted diagnostics of values that were passed on unchanged because they could not be converted */
  warnings: string | undefined;
}

/** A `lib` entry in the API form, i.e. a file name such as `lib.es2022.d.ts` rather than `es2022` */
const LIB_FILE_NAME = /^lib\..+\.d\.ts$/i;

/**
 * Splits compiler options into those in the `tsconfig.json` form, i.e. strings and string arrays
 * such as `module: "nodenext"` or `lib: ["es2022"]`, and the rest, which are kept as they are.
 * `lib` entries that are file names are kept as well, and only options for which `isConvertible`
 * returns true are considered for conversion, so that options in the API form, e.g. as returned by
 * `ts.parseJsonConfigFileContent()`, are passed on unchanged. Merge the converted options back with
 * {@link mergeConvertedOptions}.
 */
export function splitJsonCompilerOptions(
  options: Readonly<Record<string, unknown>>,
  isConvertible: (name: string) => boolean = () => true,
) {
  const json: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(options)) {
    if (!isConvertible(name)) {
      rest[name] = value;
      continue;
    }
    if (name === "lib" && Array.isArray(value)) {
      const names = value.filter((entry) => typeof entry !== "string" || !LIB_FILE_NAME.test(entry));
      if (names.length) {
        json[name] = names;
      }
      if (names.length < value.length || !value.length) {
        rest[name] = value.filter((entry) => !names.includes(entry));
      }
      continue;
    }
    const isJson =
      typeof value === "string" || (Array.isArray(value) && value.every((item) => typeof item === "string"));
    (isJson ? json : rest)[name] = value;
  }
  return { json, rest: rest as CompilerOptions };
}

/** Merges the converted options of {@link splitJsonCompilerOptions} with those it kept */
export function mergeConvertedOptions(rest: CompilerOptions, converted: CompilerOptions): CompilerOptions {
  const lib = rest.lib && converted.lib ? [...rest.lib, ...converted.lib] : undefined;
  return { ...rest, ...converted, ...(lib && { lib }) };
}

export interface ReferenceCounter {
  /** The number of references to the symbol of `identifier`, including its declaration */
  count(identifier: ts.Identifier): number;
  /** Releases the resources of the counter; it must not be used afterwards */
  dispose(): void;
}

/**
 * The parts of the TypeScript compiler API that the plugin uses, implemented by the classic API
 * of TypeScript 4.5 - 6.x and by the new API of TypeScript 7.1+.
 */
export interface Backend {
  readonly version: string;
  readonly ast: AstApi;

  parse(fileName: string, code: string): ts.SourceFile;
  fileExists(fileName: string): boolean;

  /** Finds the nearest `tsconfig.json` in `directory` or its ancestors */
  findConfigFile(directory: string): string | undefined;
  /** Reads and parses a `tsconfig.json`, or returns a formatted error if it cannot be read */
  parseConfigFile(configPath: string): ParsedConfig | { error: string };
  /**
   * Converts compiler options in the `tsconfig.json` form (e.g. `module: "nodenext"`) to the API
   * form (e.g. `ModuleKind.NodeNext`) where the compiler needs it. Values in the API form are kept
   * as they are. Relative paths that are converted are resolved against `basePath`.
   */
  convertCompilerOptions(options: Readonly<Record<string, unknown>>, basePath: string): ConvertedOptions;

  createProgram(rootNames: readonly string[], options: CompilerOptions): DtsProgram;
  resolveModuleName(moduleName: string, containingFile: string, options: CompilerOptions): ResolvedModule | undefined;
  /** Creates a reference counter for the symbols of a standalone declaration file */
  createReferenceCounter(code: string): ReferenceCounter;
  /** Releases resources that are cached across builds; they are recreated when needed */
  releaseCaches(): void;
}
