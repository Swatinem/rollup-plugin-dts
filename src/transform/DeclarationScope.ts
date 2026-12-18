import type * as ESTree from "estree";
import type * as ts from "typescript/ast";
import { ast } from "../typescript/index.js";
import {
  convertExpression,
  createDeclaration,
  createIdentifier,
  createIIFE,
  createReference,
  createReturn,
  type Range,
  withStartEnd,
} from "./astHelpers.js";
import { UnsupportedSyntaxError } from "./errors.js";

const IGNORE_TYPENODES = new Set([
  ast.SyntaxKind.LiteralType,
  ast.SyntaxKind.VoidKeyword,
  ast.SyntaxKind.UnknownKeyword,
  ast.SyntaxKind.AnyKeyword,
  ast.SyntaxKind.BooleanKeyword,
  ast.SyntaxKind.NumberKeyword,
  ast.SyntaxKind.StringKeyword,
  ast.SyntaxKind.ObjectKeyword,
  ast.SyntaxKind.NullKeyword,
  ast.SyntaxKind.UndefinedKeyword,
  ast.SyntaxKind.SymbolKeyword,
  ast.SyntaxKind.NeverKeyword,
  ast.SyntaxKind.ThisKeyword,
  ast.SyntaxKind.ThisType,
  ast.SyntaxKind.BigIntKeyword,
]);

interface DeclarationScopeOptions {
  id?: ts.Identifier;
  range: Range;
  /** Names bound at the top level of the module (declarations and imports). */
  topLevelNames?: ReadonlySet<string>;
}

export class DeclarationScope {
  declaration: ESTree.FunctionDeclaration;
  iife?: ESTree.ExpressionStatement;
  private returnExpr: ESTree.ArrayExpression;

  private topLevelNames: ReadonlySet<string>;
  /** Local names already reserved via `reserveShadowingNames`. */
  private reservedNames = new Set<string>();

  constructor({ id, range, topLevelNames = new Set() }: DeclarationScopeOptions) {
    this.topLevelNames = topLevelNames;
    if (id) {
      this.declaration = createDeclaration(id, range);
    } else {
      const { iife, fn } = createIIFE(range);
      this.iife = iife;
      this.declaration = fn as any;
    }
    const ret = createReturn();
    this.declaration.body.body.push(ret.stmt);
    this.returnExpr = ret.expr;
  }

  /**
   * As we walk the AST, we need to keep track of type variable bindings that
   * shadow the outer identifiers. To achieve this, we keep a stack of scopes,
   * represented as Maps from variable name to its declaring identifier.
   */
  scopes: Array<Map<string, ts.Identifier>> = [];
  pushScope() {
    this.scopes.push(new Map());
  }
  popScope(n = 1) {
    for (let i = 0; i < n; i++) {
      this.scopes.pop();
    }
  }
  pushTypeVariable(id: ts.Identifier) {
    const name = id.getText();
    const scope = this.scopes[this.scopes.length - 1];
    if (scope && !scope.has(name)) {
      scope.set(name, id);
    }
  }

  /**
   * An outer reference made inside a scope that declares local names must not
   * be renamed by rollup to one of these names, or it would resolve to the
   * local declaration instead. E.g. `import { A as A_ }` is renamed to `A`, but
   * inside `namespace B { type A = {} }` that name means `B.A`.
   *
   * Rollup only avoids names it knows to be used. So we reference each local
   * name once as an undeclared (global) identifier, which makes rollup pick
   * another name for any top-level binding that would collide with it.
   * Rollup never renames globals, so the identifier text stays unchanged.
   * Names bound at the module top level would not resolve to a global, so we
   * leave them alone.
   */
  private reserveShadowingNames() {
    for (const scope of this.scopes) {
      for (const [name, id] of scope) {
        if (this.reservedNames.has(name) || this.topLevelNames.has(name)) {
          continue;
        }
        this.reservedNames.add(name);
        const { ident, expr } = createReference(createIdentifier(id));
        this.declaration.params.push(expr);
        this.returnExpr.elements.push(ident);
      }
    }
  }

  pushReference(id: ESTree.Expression) {
    let name: string | undefined;
    // We convert references from TS AST to ESTree
    // to hand them off to rollup.
    // This means we have to check the left-most identifier inside our scope
    // tree and avoid to create the reference in that case
    if (id.type === "Identifier") {
      name = id.name;
    } else if (id.type === "MemberExpression") {
      const { object, property } = id;
      if (object.type === "Identifier") {
        name = object.name;
        if (property.type === "Identifier" && this.scopes.some((scope) => scope.has(property.name))) {
          // Keep the namespace qualifier: inlining its member would resolve
          // to the shadowing local type instead of the imported declaration.
          id = object;
        }
      }
    }
    if (name) {
      for (const scope of this.scopes) {
        if (scope.has(name)) {
          return;
        }
      }
    }
    // `this` is a reserved keyword that retrains meaning in certain Type-only contexts, including classes
    if (name === "this") return;
    this.reserveShadowingNames();
    const { ident, expr } = createReference(id);

    this.declaration.params.push(expr);
    this.returnExpr.elements.push(ident);
  }
  pushIdentifierReference(id: ts.Identifier | ts.StringLiteral) {
    this.pushReference(createIdentifier(id));
  }

  convertEntityName(node: ts.EntityName): ESTree.Expression {
    if (ast.isIdentifier(node)) {
      return createIdentifier(node);
    }
    return withStartEnd(
      {
        type: "MemberExpression",
        computed: false,
        optional: false,
        object: this.convertEntityName(node.left),
        property: createIdentifier(node.right),
      },
      node,
    );
  }

  convertPropertyAccess(node: ts.PropertyAccessExpression): ESTree.Expression {
    // hm, we only care about property access expressions here…
    if (!ast.isIdentifier(node.expression) && !ast.isPropertyAccessExpression(node.expression)) {
      throw new UnsupportedSyntaxError(node.expression);
    }

    if (ast.isPrivateIdentifier(node.name)) {
      throw new UnsupportedSyntaxError(node.name);
    }

    const object = ast.isIdentifier(node.expression)
      ? createIdentifier(node.expression)
      : this.convertPropertyAccess(node.expression);

    return withStartEnd(
      {
        type: "MemberExpression",
        computed: false,
        optional: false,
        object,
        property: createIdentifier(node.name),
      },
      node,
    );
  }

  convertComputedPropertyName(node: ts.Node) {
    // not every node with a computed property name has a `name`, e.g. index and call signatures
    const { name } = node as { name?: ts.Node };
    if (!name || !ast.isComputedPropertyName(name)) {
      return;
    }
    const { expression } = name;
    if (ast.isLiteralExpression(expression) || ast.isPrefixUnaryExpression(expression)) {
      return;
    }
    if (ast.isIdentifier(expression)) {
      return this.pushReference(createIdentifier(expression));
    }
    if (ast.isPropertyAccessExpression(expression)) {
      return this.pushReference(this.convertPropertyAccess(expression));
    }
    throw new UnsupportedSyntaxError(expression);
  }

  convertParametersAndType(node: ts.SignatureDeclaration) {
    this.convertComputedPropertyName(node);
    const typeVariables = this.convertTypeParameters(node.typeParameters);
    for (const param of node.parameters) {
      this.convertTypeNode(param.type);
    }
    this.convertTypeNode(node.type);
    this.popScope(typeVariables);
  }

  convertHeritageClauses(node: ts.InterfaceDeclaration | ts.ClassDeclaration) {
    for (const heritage of node.heritageClauses || []) {
      for (const type of heritage.types) {
        // TypeScript 7 parses interface `extends` and class `implements` clauses as type references
        if (ast.isTypeReferenceNode(type)) {
          this.convertTypeNode(type);
          continue;
        }
        this.pushReference(convertExpression(type.expression));
        this.convertTypeArguments(type);
      }
    }
  }

  convertTypeArguments(node: { typeArguments?: ts.NodeArray<ts.TypeNode> | undefined }) {
    if (!node.typeArguments) {
      return;
    }
    for (const arg of node.typeArguments) {
      this.convertTypeNode(arg);
    }
  }

  convertMembers(members: ts.NodeArray<ts.TypeElement | ts.ClassElement>): void {
    for (const node of members) {
      if (ast.isPropertyDeclaration(node) || ast.isPropertySignatureDeclaration(node) || ast.isIndexSignatureDeclaration(node)) {
        if (ast.isPropertyDeclaration(node) && node.initializer && ast.isPropertyAccessExpression(node.initializer)) {
          this.pushReference(this.convertPropertyAccess(node.initializer));
        }
        this.convertComputedPropertyName(node);
        this.convertTypeNode(node.type);
        continue;
      }
      if (
        ast.isMethodDeclaration(node) ||
        ast.isMethodSignatureDeclaration(node) ||
        ast.isConstructorDeclaration(node) ||
        ast.isConstructSignatureDeclaration(node) ||
        ast.isCallSignatureDeclaration(node) ||
        ast.isGetAccessorDeclaration(node) ||
        ast.isSetAccessorDeclaration(node)
      ) {
        this.convertParametersAndType(node);
      } else {
        throw new UnsupportedSyntaxError(node);
      }
    }
  }

  convertTypeParameters(params?: ts.NodeArray<ts.TypeParameterDeclaration>) {
    if (!params) {
      return 0;
    }
    for (const node of params) {
      this.convertTypeNode(node.constraint);
      this.convertTypeNode(ast.getTypeParameterDefault(node));
      this.pushScope();
      this.pushTypeVariable(node.name);
    }
    return params.length;
  }

  convertTypeNode(node?: ts.TypeNode): void {
    if (!node) {
      return;
    }
    if (IGNORE_TYPENODES.has(node.kind)) {
      return;
    }
    if (ast.isTypeReferenceNode(node)) {
      this.pushReference(this.convertEntityName(node.typeName));
      this.convertTypeArguments(node);
      return;
    }
    if (ast.isTypeLiteralNode(node)) {
      this.convertMembers(node.members);
      return;
    }

    if (ast.isArrayTypeNode(node)) {
      this.convertTypeNode(node.elementType);
      return;
    }
    if (ast.isTupleTypeNode(node)) {
      for (const type of node.elements) {
        this.convertTypeNode(type);
      }
      return;
    }
    if (
      ast.isNamedTupleMember(node) ||
      ast.isParenthesizedTypeNode(node) ||
      ast.isTypeOperatorNode(node) ||
      ast.isTypePredicateNode(node)
    ) {
      this.convertTypeNode(node.type);
      return;
    }
    if (ast.isUnionTypeNode(node) || ast.isIntersectionTypeNode(node)) {
      for (const type of node.types) {
        this.convertTypeNode(type);
      }
      return;
    }
    if (ast.isMappedTypeNode(node)) {
      const { typeParameter, type, nameType } = node;
      this.convertTypeNode(typeParameter.constraint);
      this.pushScope();
      this.pushTypeVariable(typeParameter.name);
      this.convertTypeNode(type);
      if (nameType) {
        this.convertTypeNode(nameType);
      }
      this.popScope();
      return;
    }
    if (ast.isConditionalTypeNode(node)) {
      this.convertTypeNode(node.checkType);
      this.pushScope();
      this.convertTypeNode(node.extendsType);
      this.convertTypeNode(node.trueType);
      this.convertTypeNode(node.falseType);
      this.popScope();
      return;
    }
    if (ast.isIndexedAccessTypeNode(node)) {
      this.convertTypeNode(node.objectType);
      this.convertTypeNode(node.indexType);
      return;
    }
    if (ast.isFunctionOrConstructorTypeNode(node)) {
      this.convertParametersAndType(node);
      return;
    }
    if (ast.isTypeQueryNode(node)) {
      const reference = this.convertEntityName(node.exprName);
      this.pushReference(reference);
      this.convertTypeArguments(node);

      return;
    }
    if (ast.isRestTypeNode(node)) {
      this.convertTypeNode(node.type);
      return;
    }
    if (ast.isOptionalTypeNode(node)) {
      this.convertTypeNode(node.type);
      return;
    }
    if (ast.isTemplateLiteralTypeNode(node)) {
      for (const span of node.templateSpans) {
        this.convertTypeNode(span.type);
      }
      return;
    }

    if (ast.isInferTypeNode(node)) {
      const { typeParameter } = node;
      this.convertTypeNode(typeParameter.constraint);
      this.pushTypeVariable(typeParameter.name);
      return;
    } else {
      throw new UnsupportedSyntaxError(node);
    }
  }

  convertNamespace(node: ts.ModuleDeclaration, relaxedModuleBlock = false) {
    this.pushScope();

    if (relaxedModuleBlock && node.body && ast.isModuleDeclaration(node.body)) {
      this.convertNamespace(node.body, true);
      return;
    }
    if (!node.body || !ast.isModuleBlock(node.body)) {
      throw new UnsupportedSyntaxError(node, `namespace must have a "ModuleBlock" body.`);
    }

    const { statements } = node.body;

    // first, hoist all the declarations for correct shadowing
    for (const stmt of statements) {
      if (
        ast.isEnumDeclaration(stmt) ||
        ast.isFunctionDeclaration(stmt) ||
        ast.isClassDeclaration(stmt) ||
        ast.isInterfaceDeclaration(stmt) ||
        ast.isTypeAliasDeclaration(stmt) ||
        ast.isModuleDeclaration(stmt)
      ) {
        if (stmt.name && ast.isIdentifier(stmt.name)) {
          this.pushTypeVariable(stmt.name);
        } else {
          throw new UnsupportedSyntaxError(stmt, "non-Identifier name not supported");
        }
        continue;
      }
      if (ast.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ast.isIdentifier(decl.name)) {
            this.pushTypeVariable(decl.name);
          } else {
            throw new UnsupportedSyntaxError(decl, "non-Identifier name not supported");
          }
        }
        continue;
      }
      if (ast.isImportDeclaration(stmt)) {
        if (stmt.importClause) {
          if (stmt.importClause.name) {
            this.pushTypeVariable(stmt.importClause.name);
          }
          if (stmt.importClause.namedBindings) {
            if (ast.isNamespaceImport(stmt.importClause.namedBindings)) {
              this.pushTypeVariable(stmt.importClause.namedBindings.name);
            } else {
              for (const el of stmt.importClause.namedBindings.elements) {
                this.pushTypeVariable(el.name);
              }
            }
          }
        }
        continue;
      }
      if (ast.isImportEqualsDeclaration(stmt)) {
        this.pushTypeVariable(stmt.name);
        continue;
      }
      if (ast.isExportDeclaration(stmt)) {
        // noop
      } else {
        throw new UnsupportedSyntaxError(stmt, "namespace child (hoisting) not supported yet");
      }
    }

    // and then walk all the children like normal…
    for (const stmt of statements) {
      if (ast.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (decl.type) {
            this.convertTypeNode(decl.type);
          }
        }
        continue;
      }
      if (ast.isFunctionDeclaration(stmt)) {
        this.convertParametersAndType(stmt);
        continue;
      }
      if (ast.isInterfaceDeclaration(stmt) || ast.isClassDeclaration(stmt)) {
        const typeVariables = this.convertTypeParameters(stmt.typeParameters);
        this.convertHeritageClauses(stmt);
        this.convertMembers(stmt.members);
        this.popScope(typeVariables);
        continue;
      }
      if (ast.isTypeAliasDeclaration(stmt)) {
        const typeVariables = this.convertTypeParameters(stmt.typeParameters);
        this.convertTypeNode(stmt.type);
        this.popScope(typeVariables);
        continue;
      }
      if (ast.isModuleDeclaration(stmt)) {
        this.convertNamespace(stmt, relaxedModuleBlock);
        continue;
      }
      if (ast.isEnumDeclaration(stmt)) {
        // noop
        continue;
      }
      // handle imports in the walking pass
      if (ast.isImportDeclaration(stmt)) {
        // noop, already handled by hoisting
        continue;
      }
      if (ast.isImportEqualsDeclaration(stmt)) {
        if (ast.isEntityName(stmt.moduleReference)) {
          this.pushReference(this.convertEntityName(stmt.moduleReference));
        }
        // we ignore `import foo = require(...)` as that is a module import
        continue;
      }
      if (ast.isExportDeclaration(stmt)) {
        if (stmt.exportClause) {
          if (ast.isNamespaceExport(stmt.exportClause)) {
            throw new UnsupportedSyntaxError(stmt.exportClause);
          }
          for (const decl of stmt.exportClause.elements) {
            const id = decl.propertyName || decl.name;
            this.pushIdentifierReference(id);
          }
        }
      } else {
        throw new UnsupportedSyntaxError(stmt, "namespace child (walking) not supported yet");
      }
    }

    this.popScope();
  }
}
