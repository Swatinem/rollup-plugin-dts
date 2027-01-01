import type * as ESTree from "estree";
import ts from "typescript";
import { collectBindingNames, convertExpression, createIdentifier, createProgram, withStartEnd } from "./astHelpers.js";
import { DeclarationScope } from "./DeclarationScope.js";
import { UnsupportedSyntaxError } from "./errors.js";

type ESTreeImports = ESTree.ImportDeclaration["specifiers"];

interface ConvertInput {
  sourceFile: ts.SourceFile;
}

interface ConvertOutput {
  ast: ESTree.Program;
}

export function convert({ sourceFile }: ConvertInput): ConvertOutput {
  const transformer = new Transformer(sourceFile);
  return transformer.transform();
}

function collectTopLevelNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (
      (ts.isEnumDeclaration(stmt) ||
        ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isModuleDeclaration(stmt) ||
        ts.isImportEqualsDeclaration(stmt)) &&
      stmt.name &&
      ts.isIdentifier(stmt.name)
    ) {
      names.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        for (const id of collectBindingNames(decl.name)) {
          names.add(id.text);
        }
      }
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      const { name, namedBindings } = stmt.importClause;
      if (name) {
        names.add(name.text);
      }
      if (namedBindings) {
        if (ts.isNamespaceImport(namedBindings)) {
          names.add(namedBindings.name.text);
        } else {
          for (const el of namedBindings.elements) {
            names.add(el.name.text);
          }
        }
      }
    }
  }
  return names;
}

class Transformer {
  ast: ESTree.Program;

  declarations = new Map<string, DeclarationScope>();
  topLevelNames: Set<string>;

  constructor(public sourceFile: ts.SourceFile) {
    this.ast = createProgram(sourceFile);
    this.topLevelNames = collectTopLevelNames(sourceFile);
    for (const stmt of sourceFile.statements) {
      this.convertStatement(stmt);
    }
  }

  transform(): ConvertOutput {
    return {
      ast: this.ast,
    };
  }

  pushStatement(node: ESTree.Statement | ESTree.ModuleDeclaration) {
    this.ast.body.push(node);
  }

  createDeclaration(node: ts.Node, id?: ts.Identifier) {
    const range = { start: node.getFullStart(), end: node.getEnd() };
    if (!id) {
      const scope = new DeclarationScope({ range, topLevelNames: this.topLevelNames });
      this.pushStatement(scope.iife!);
      return scope;
    }

    const name = id.getText();
    // We have re-ordered and grouped declarations in `reorderStatements`,
    // so we can assume same-name statements are next to each other, so we just
    // bump the `end` range.
    const scope = new DeclarationScope({ id, range, topLevelNames: this.topLevelNames });
    const existingScope = this.declarations.get(name);
    if (existingScope) {
      existingScope.pushIdentifierReference(id);
      (existingScope.declaration as any).end = range.end;

      // we possibly have other declarations, such as an ExportDeclaration in
      // between, which should also be updated to the correct start/end.
      const selfIdx = this.ast.body.findIndex((node) => node == existingScope.declaration);
      for (let i = selfIdx + 1; i < this.ast.body.length; i++) {
        const decl = this.ast.body[i] as any;
        decl.start = decl.end = range.end;
      }
    } else {
      this.pushStatement(scope.declaration);
      this.declarations.set(name, scope);
    }
    return existingScope || scope;
  }

  convertStatement(node: ts.Node) {
    if (ts.isEnumDeclaration(node)) {
      return this.convertEnumDeclaration(node);
    }
    if (ts.isFunctionDeclaration(node)) {
      return this.convertFunctionDeclaration(node);
    }
    if (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) {
      return this.convertClassOrInterfaceDeclaration(node);
    }
    if (ts.isTypeAliasDeclaration(node)) {
      return this.convertTypeAliasDeclaration(node);
    }
    if (ts.isVariableStatement(node)) {
      return this.convertVariableStatement(node);
    }
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
      return this.convertExportDeclaration(node);
    }
    if (ts.isModuleDeclaration(node)) {
      return this.convertNamespaceDeclaration(node);
    }
    if (node.kind === ts.SyntaxKind.NamespaceExportDeclaration) {
      // just ignore `export as namespace FOO` statements…
      return this.removeStatement(node);
    }
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
      return this.convertImportDeclaration(node);
    } else {
      throw new UnsupportedSyntaxError(node);
    }
  }

  removeStatement(node: ts.Node) {
    this.pushStatement(
      withStartEnd(
        {
          type: "ExpressionStatement",
          expression: { type: "Literal", value: "pls remove me" },
        },
        node,
      ),
    );
  }

  convertNamespaceDeclaration(node: ts.ModuleDeclaration) {
    // we want to keep `declare global` augmentations, and we want to
    // pull in all the things referenced inside.
    // so for this case, we need to figure out some way so that rollup does
    // the right thing and not rename these…
    const isGlobalAugmentation = node.flags & ts.NodeFlags.GlobalAugmentation;

    if (isGlobalAugmentation || !ts.isIdentifier(node.name)) {
      const scope = this.createDeclaration(node);
      scope.convertNamespace(node, true);
      return;
    }

    const scope = this.createDeclaration(node, node.name);
    scope.pushIdentifierReference(node.name);
    scope.convertNamespace(node, true);
  }

  convertEnumDeclaration(node: ts.EnumDeclaration) {
    const scope = this.createDeclaration(node, node.name);
    scope.pushIdentifierReference(node.name);
  }

  convertFunctionDeclaration(node: ts.FunctionDeclaration) {
    if (!node.name) {
      throw new UnsupportedSyntaxError(node, "FunctionDeclaration should have a name");
    }

    const scope = this.createDeclaration(node, node.name);
    scope.pushIdentifierReference(node.name);
    scope.convertParametersAndType(node);
  }

  convertClassOrInterfaceDeclaration(node: ts.ClassDeclaration | ts.InterfaceDeclaration) {
    if (!node.name) {
      throw new UnsupportedSyntaxError(node, "ClassDeclaration / InterfaceDeclaration should have a name");
    }

    const scope = this.createDeclaration(node, node.name);

    const typeVariables = scope.convertTypeParameters(node.typeParameters);
    scope.convertHeritageClauses(node);
    scope.convertMembers(node.members);
    scope.popScope(typeVariables);
  }

  convertTypeAliasDeclaration(node: ts.TypeAliasDeclaration) {
    /**
     * TODO: type-only import/export fixer.
     * Temporarily disable the type-only import/export transformation,
     * because the current implementation is unsafe.
     *
     * Issue: https://github.com/Swatinem/rollup-plugin-dts/issues/340
     */
    // if(parseTypeOnlyName(node.name.text).isTypeOnly) {
    //   this.pushStatement(convertTypeOnlyHintStatement(node))
    //   return
    // }

    const scope = this.createDeclaration(node, node.name);

    const typeVariables = scope.convertTypeParameters(node.typeParameters);
    scope.convertTypeNode(node.type);
    scope.popScope(typeVariables);
  }

  convertVariableStatement(node: ts.VariableStatement) {
    const { declarations } = node.declarationList;
    if (declarations.length !== 1) {
      throw new UnsupportedSyntaxError(node, "VariableStatement with more than one declaration not yet supported");
    }
    for (const decl of declarations) {
      if (ts.isIdentifier(decl.name)) {
        const scope = this.createDeclaration(node, decl.name);
        scope.convertTypeNode(decl.type);

        // Track references in the initializer (e.g., for object literals)
        if (decl.initializer) {
          this.trackExpressionReferences(decl.initializer, scope);
        }
        continue;
      }

      const { flags } = node.declarationList;
      const kw = flags & ts.NodeFlags.Let ? "let" : flags & ts.NodeFlags.Const ? "const" : "var";
      const declStart = node.getStart();
      const kwEnd = node.declarationList.getStart() + kw.length;
      const kind = this.sourceFile.text.slice(declStart, kwEnd);
      const range = { start: declStart, end: node.getEnd() };
      const scope = new DeclarationScope({ range: { start: node.getFullStart(), end: node.getEnd() }, topLevelNames: this.topLevelNames });
      scope.convertTypeNode(decl.type);
      if (decl.initializer) {
        this.trackExpressionReferences(decl.initializer, scope);
      }

      const refs: ESTree.Expression[] = [];
      for (const param of scope.declaration.params) {
        if (param.type === "AssignmentPattern") {
          refs.push(param.right);
        }
      }

      const declarator: ESTree.VariableDeclarator = withStartEnd(
        {
          type: "VariableDeclarator",
          id: this.convertBindingPattern(decl.name),
          init:
            refs.length > 0
              ? {
                  type: "ArrayExpression",
                  elements: refs,
                }
              : null,
        },
        decl,
      );

      this.pushStatement(
        withStartEnd(
          {
            type: "VariableDeclaration",
            kind: kind as ESTree.VariableDeclaration["kind"],
            declarations: [declarator],
          },
          range,
        ),
      );
    }
  }

  private convertBindingPattern(name: ts.BindingName): ESTree.Pattern {
    if (ts.isIdentifier(name)) {
      return createIdentifier(name);
    }
    if (ts.isArrayBindingPattern(name)) {
      return withStartEnd<ESTree.ArrayPattern>(
        {
          type: "ArrayPattern",
          elements: name.elements.map((el) => {
            if (ts.isOmittedExpression(el)) {
              return null;
            }
            const target = this.convertBindingPattern(el.name);
            if (el.dotDotDotToken) {
              return withStartEnd<ESTree.RestElement>(
                {
                  type: "RestElement",
                  argument: target,
                },
                el,
              );
            }
            return target;
          }),
        },
        name,
      );
    }
    return withStartEnd<ESTree.ObjectPattern>(
      {
        type: "ObjectPattern",
        properties: name.elements.map((el): ESTree.AssignmentProperty | ESTree.RestElement => {
          const target = this.convertBindingPattern(el.name);
          if (el.dotDotDotToken) {
            return withStartEnd<ESTree.RestElement>(
              {
                type: "RestElement",
                argument: target,
              },
              el,
            );
          }
          const shorthand = !el.propertyName;
          let key: ESTree.Expression;
          if (!el.propertyName) {
            key = createIdentifier(el.name as ts.Identifier);
          } else if (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)) {
            key = createIdentifier(el.propertyName);
          } else if (ts.isNumericLiteral(el.propertyName)) {
            key = { type: "Literal", value: Number(el.propertyName.text), raw: el.propertyName.text };
          } else if (ts.isComputedPropertyName(el.propertyName)) {
            key = convertExpression(el.propertyName.expression);
          } else {
            throw new UnsupportedSyntaxError(el.propertyName, "Unsupported property name in binding pattern");
          }
          return withStartEnd<ESTree.AssignmentProperty>(
            {
              type: "Property",
              kind: "init",
              method: false,
              shorthand,
              computed: Boolean(el.propertyName && ts.isComputedPropertyName(el.propertyName)),
              key,
              value: target,
            },
            el,
          );
        }),
      },
      name,
    );
  }

  // Helper to track identifier references in expressions
  private trackExpressionReferences(expr: ts.Expression, scope: DeclarationScope) {
    if (ts.isIdentifier(expr)) {
      scope.pushIdentifierReference(expr);
    } else if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isShorthandPropertyAssignment(prop)) {
          scope.pushIdentifierReference(prop.name);
        } else if (ts.isPropertyAssignment(prop)) {
          this.trackExpressionReferences(prop.initializer, scope);
        }
      }
    } else if (ts.isArrayLiteralExpression(expr)) {
      for (const elem of expr.elements) {
        if (ts.isExpression(elem)) {
          this.trackExpressionReferences(elem, scope);
        }
      }
    } else if (ts.isPropertyAccessExpression(expr)) {
      this.trackExpressionReferences(expr.expression, scope);
    }
  }

  convertExportDeclaration(node: ts.ExportDeclaration | ts.ExportAssignment) {
    if (ts.isExportAssignment(node)) {
      this.pushStatement(
        withStartEnd(
          {
            type: "ExportDefaultDeclaration",
            declaration: convertExpression(node.expression),
          },
          node,
        ),
      );
      return;
    }

    const source = node.moduleSpecifier ? (convertExpression(node.moduleSpecifier) as any) : undefined;

    if (!node.exportClause) {
      // export * from './other'
      this.pushStatement(
        withStartEnd(
          {
            type: "ExportAllDeclaration",
            source,
            exported: null,
            attributes: [],
          },
          node,
        ),
      );
    } else if (ts.isNamespaceExport(node.exportClause)) {
      // export * as name from './other'
      this.pushStatement(
        withStartEnd(
          {
            type: "ExportAllDeclaration",
            source,
            exported: createIdentifier(node.exportClause.name),
            attributes: [],
          },
          node,
        ),
      );
    } else {
      // export { name } from './other'
      const specifiers: Array<ESTree.ExportSpecifier> = [];
      for (const elem of node.exportClause.elements) {
        specifiers.push(this.convertExportSpecifier(elem));
      }

      this.pushStatement(
        withStartEnd(
          {
            type: "ExportNamedDeclaration",
            declaration: null,
            specifiers,
            source,
            attributes: [],
          },
          node,
        ),
      );
    }
  }

  convertImportDeclaration(node: ts.ImportDeclaration | ts.ImportEqualsDeclaration) {
    if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isEntityName(node.moduleReference)) {
        const scope = this.createDeclaration(node, node.name);
        scope.pushReference(scope.convertEntityName(node.moduleReference));
        return;
      }

      // assume its like `import default`
      if (!ts.isExternalModuleReference(node.moduleReference)) {
        throw new UnsupportedSyntaxError(node, "ImportEquals should have a literal source.");
      }
      this.pushStatement(
        withStartEnd(
          {
            type: "ImportDeclaration",
            specifiers: [
              {
                type: "ImportDefaultSpecifier",
                local: createIdentifier(node.name),
              },
            ],
            source: convertExpression(node.moduleReference.expression) as any,
            attributes: [],
          },
          node,
        ),
      );
      return;
    }
    const source = convertExpression(node.moduleSpecifier) as any;

    const specifiers: ESTreeImports =
      node.importClause && node.importClause.namedBindings
        ? this.convertNamedImportBindings(node.importClause.namedBindings)
        : [];
    if (node.importClause && node.importClause.name) {
      specifiers.push({
        type: "ImportDefaultSpecifier",
        local: createIdentifier(node.importClause.name),
      });
    }

    this.pushStatement(
      withStartEnd(
        {
          type: "ImportDeclaration",
          specifiers,
          source,
          attributes: [],
        },
        node,
      ),
    );
  }

  convertNamedImportBindings(node: ts.NamedImportBindings): ESTreeImports {
    if (ts.isNamedImports(node)) {
      return node.elements.map((el) => {
        const local = createIdentifier(el.name);
        const imported = el.propertyName ? createIdentifier(el.propertyName) : local;
        return {
          type: "ImportSpecifier",
          local,
          imported,
        } as ESTree.ImportSpecifier;
      });
    }
    return [
      {
        type: "ImportNamespaceSpecifier",
        local: createIdentifier(node.name),
      },
    ];
  }

  convertExportSpecifier(node: ts.ExportSpecifier): ESTree.ExportSpecifier {
    const exported = createIdentifier(node.name);
    return {
      type: "ExportSpecifier",
      exported: exported,
      local: node.propertyName ? createIdentifier(node.propertyName) : exported,
    };
  }
}
