import MagicString from "magic-string";
import type * as ts from "typescript/ast";
import { ast, backend, type ReferenceCounter } from "../typescript/index.js";
import { parse } from "../helpers.js";

type ImportDeclarationWithClause = ts.ImportDeclaration & Required<Pick<ts.ImportDeclaration, 'importClause'>>;
type ExportDeclarationWithClause = ts.ExportDeclaration & Required<Pick<ts.ExportDeclaration, 'exportClause'>>;

export class TypeOnlyFixer {
  private readonly rawCode: string;
  private readonly code: MagicString;
  private readonly source: ts.SourceFile;
  private references: ReferenceCounter | undefined;

  private types: Set<string> = new Set();
  private values: Set<string> = new Set();
  private typeHints: Map<string, number> = new Map();
  private reExportTypeHints: Map<string, number> = new Map();

  private importNodes: ImportDeclarationWithClause[] = [];
  private exportNodes: ExportDeclarationWithClause[] = [];

  constructor(fileName: string, rawCode: string) {
    this.rawCode = rawCode;
    this.source = parse(fileName, rawCode);
    this.code = new MagicString(rawCode);
  }


  fix() {
    this.analyze(this.source.statements);

    if(this.typeHints.size || this.reExportTypeHints.size) {
      this.references = backend.createReferenceCounter(this.rawCode);
      try {
        this.importNodes.forEach((node) => this.fixTypeOnlyImport(node));
      } finally {
        this.references.dispose();
      }
    }
    if(this.types.size) {
      this.exportNodes.forEach((node) => this.fixTypeOnlyExport(node));
    }

    return this.types.size
      ? {
          magicCode: this.code,
        }
      : {
          code: this.rawCode,
          map: null,
        };
  }

  private fixTypeOnlyImport(node: ImportDeclarationWithClause) {
    let hasRemoved = false;
    const typeImports: string[] = [];
    const valueImports: string[] = [];

    const specifier = node.moduleSpecifier.getText();
    const nameNode = node.importClause.name
    const namedBindings = node.importClause.namedBindings;

    if(nameNode) {
      const name = nameNode.text;
      if(this.isTypeOnly(name)) {
        if(this.isUselessImport(nameNode)) {
          hasRemoved = true;
        } else {
          // import A from 'a';    ->   import type A from 'a';
          typeImports.push(`import type ${name} from ${specifier};`);
        }
      } else {
        valueImports.push(`import ${name} from ${specifier};`);
      }
    }

    if(namedBindings && ast.isNamespaceImport(namedBindings)) {
      const name = namedBindings.name.text;
      if(this.isTypeOnly(name)) {
        if(this.isUselessImport(namedBindings.name)) {
          hasRemoved = true;
        } else {
          // import * as A from 'a';   ->   import type * as A from 'a';
          typeImports.push(`import type * as ${name} from ${specifier};`);
        }
      } else {
        valueImports.push(`import * as ${name} from ${specifier};`);
      }
    }

    if(namedBindings && ast.isNamedImports(namedBindings)) {
      const typeNames: string[] = [];
      const valueNames: string[] = [];

      for(const element of namedBindings.elements) {
        if(this.isTypeOnly(element.name.text)) {
          if(this.isUselessImport(element.name)) {
            hasRemoved = true;
          } else {
            // import { A as B } from 'a';   ->   import type { A as B } from 'a';
            typeNames.push(element.getText());
          }
        } else {
          valueNames.push(element.getText());
        }
      }

      if(typeNames.length) {
        typeImports.push(`import type { ${typeNames.join(', ')} } from ${specifier};`)
      }
      if(valueNames.length) {
        valueImports.push(`import { ${valueNames.join(', ')} } from ${specifier};`)
      }
    }

    if(typeImports.length || hasRemoved) {
      this.code.overwrite(
        node.getStart(),
        node.getEnd(),
        [...valueImports, ...typeImports].join(`\n${getNodeIndent(node)}`),
      );
    }
  }

  private fixTypeOnlyExport(node: ExportDeclarationWithClause) {
    const typeExports: string[] = [];
    const valueExports: string[] = [];
    const specifier = node.moduleSpecifier?.getText();

    if(ast.isNamespaceExport(node.exportClause)) {
      const name = node.exportClause.name.text;
      if(this.isReExportTypeOnly(name)) {
        // export * as A from 'a';   ->   export type * as A from 'a';
        typeExports.push(`export type * as ${name} from ${specifier!};`)
      } else {
        valueExports.push(`export * as ${name} from ${specifier!};`)
      }
    }

    if(ast.isNamedExports(node.exportClause)) {
      const typeNames: string[] = [];
      const valueNames: string[] = [];

      for(const element of node.exportClause.elements) {
        const name = element.propertyName?.text || element.name.text;
        const isType = node.moduleSpecifier
          ? this.isReExportTypeOnly(element.name.text)
          : this.isTypeOnly(name);
        if(isType) {
          // export { A as B } from 'a';   ->   export type { A as B } from 'a';
          typeNames.push(getExportSpecifierBinding(element))
        } else {
          // export { A as B };   ->   export { A as B };
          valueNames.push(element.getText())
        }
      }

      if(typeNames.length) {
        typeExports.push(`export type { ${typeNames.join(', ')} }${specifier ? ` from ${specifier}` : ''};`)
      }
      if(valueNames.length) {
        valueExports.push(`export { ${valueNames.join(', ')} }${specifier ? ` from ${specifier}` : ''};`)
      }
    }

    if(typeExports.length) {
      this.code.overwrite(
        node.getStart(),
        node.getEnd(),
        [...valueExports, ...typeExports].join(`\n${getNodeIndent(node)}`)
      );
    }
  }

  private analyze(nodes: Iterable<ts.Node>) {
    for (const node of nodes) {
      if(ast.isImportDeclaration(node) && node.importClause) {
        this.importNodes.push(node as ImportDeclarationWithClause);
        continue;
      }

      if(ast.isExportDeclaration(node) && node.exportClause) {
        this.exportNodes.push(node as ExportDeclarationWithClause);
        continue;
      }

      if (ast.isInterfaceDeclaration(node)) {
        this.types.add(node.name.text);
        continue;
      }

      if(ast.isTypeAliasDeclaration(node)) {
        const alias = node.name.text;
        this.types.add(alias);

        /**
         * TODO: type-only import/export fixer.
         * Temporarily disable the type-only import/export transformation,
         * because the current implementation is unsafe.
         * 
         * Issue: https://github.com/Swatinem/rollup-plugin-dts/issues/340
         */
        // if (ast.isTypeReferenceNode(node.type) && ast.isIdentifier(node.type.typeName)) {
        //   const reference = node.type.typeName.text;
        //   const aliasHint = parseTypeOnlyName(alias);

        //   if(aliasHint.isTypeOnly) {
        //     this.DEBUG && console.log(`${reference} is a type (from type-only hint)`);
        //     this.types.add(reference);
        //     this.typeHints.set(reference, (this.typeHints.get(reference) || 0) + 1);
        //     if(aliasHint.isReExport) {
        //       const reExportName = alias.split(TYPE_ONLY_RE_EXPORT)[0]!
        //       this.DEBUG && console.log(`${reExportName} is a type (from type-only re-export hint)`);
        //       this.reExportTypeHints.set(reExportName, (this.reExportTypeHints.get(reExportName) || 0) + 1);
        //     }
        //     this.code.remove(node.getStart(), node.getEnd());
        //   }
        // }
        continue;
      }

      if (
        ast.isEnumDeclaration(node) ||
        ast.isFunctionDeclaration(node) ||
        ast.isClassDeclaration(node) ||
        ast.isVariableStatement(node)
      ) {
        if (ast.isVariableStatement(node)) {
          for (const declaration of node.declarationList.declarations) {
            if (ast.isIdentifier(declaration.name)) {
              this.values.add(declaration.name.text);
            }
          }
        } else {
          if (node.name) {
            this.values.add(node.name.text);
          }
        }
        continue;
      }

      if (ast.isModuleBlock(node)) {
        this.analyze(node.statements);
        continue;
      }

      if (ast.isModuleDeclaration(node)) {
        if (node.name && ast.isIdentifier(node.name)) {
          this.values.add(node.name.text);
        }
        this.analyze(node.getChildren());
        continue;
      }

    }
  }

  // The type-hint statements may lead to redundant import statements.
  // After type-hint statements been removed,
  // it is better to also remove these redundant import statements as well.
  // Of course, this is not necessary since it won't cause issues,
  // but it can make the output bundles cleaner :)
  private isUselessImport(node: ts.Identifier) {
    // `referenceCount` contains it self.
    const referenceCount = this.references!.count(node);
    const typeHintCount = this.typeHints.get(node.text);
    return (typeHintCount && typeHintCount + 1 >= referenceCount);
  }

  private isTypeOnly(name: string) {
    return this.typeHints.has(name)
      || (this.types.has(name) && !this.values.has(name));
  }

  private isReExportTypeOnly(name: string) {
    return this.reExportTypeHints.has(name);
  }
}

function getNodeIndent(node: ts.Node) {
  const match = node.getFullText().match(/^(?:\n*)([ ]*)/)
  return ' '.repeat(match?.[1]?.length || 0);
}

function getExportSpecifierBinding(element: ts.ExportSpecifier) {
  if(element.propertyName) {
    return `${element.propertyName.getText()} as ${element.name.getText()}`;
  }

  return element.name.getText();
}

let typeOnlyHintIds = 0;
const TYPE_ONLY = '$TYPE_ONLY_';
const TYPE_ONLY_RE_EXPORT = '$TYPE_ONLY_RE_EXPORT_';

export function createTypeOnlyName(name: string) {
  return `${name}${TYPE_ONLY}${typeOnlyHintIds++}`;
}
export function createTypeOnlyReExportName(name: string) {
  return `${name}${TYPE_ONLY_RE_EXPORT}${typeOnlyHintIds++}`;
}

export function parseTypeOnlyName(name: string) {
  const isReExport = name.includes(TYPE_ONLY_RE_EXPORT);
  const isTypeOnly = isReExport || name.includes(TYPE_ONLY);

  return { isTypeOnly, isReExport };
}
