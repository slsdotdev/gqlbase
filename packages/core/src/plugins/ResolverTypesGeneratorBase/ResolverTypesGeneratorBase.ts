import ts from "typescript";
import { ITransformerContext } from "../../context/ITransformerContext.js";
import {
  DefinitionNode,
  FieldNode,
  InterfaceNode,
  isEnumNode,
  isInputObjectNode,
  isInterfaceNode,
  isNullableTypeNode,
  isObjectNode,
  isOperationNode,
  isUnionNode,
  ObjectNode,
  UnionNode,
} from "../../definition/index.js";
import { TransformerPluginExecutionError } from "@gqlbase/shared/errors";
import { isInternal } from "../InternalUtilsPlugin/index.js";
import { collectPublicDefinitions, isPublicSchemaField } from "../SchemaGeneratorPlugin/index.js";
import { isRelationField } from "../RelationsPlugin/index.js";
import { isSchemaTypeField } from "../ModelTypesGeneratorPlugin/index.js";
import { isSemanticNullable } from "../RfcFeaturesPlugin/index.js";
import {
  TypesGeneratorBase,
  createTypeReferences,
  getTypePartName,
  type TypeReferences,
} from "../TypesGeneratorBase/index.js";
import {
  isComputed,
  registerComputedDirective,
  ResolverDirective,
  type ResolverTypesOptions,
} from "./ResolverTypesGeneratorBase.utils.js";

export type PublicType = ObjectNode | InterfaceNode | UnionNode;

const UTILITY_TYPES = ["WithTypename", "WithRequiredTypename", "WithOptional", "Override"];

/**
 * The resolver types every runtime shares: the API's types under their schema names, built from the schema types' parts, and a
 * `Definition` entry (`{ source; args; result }`) for each typed field.
 *
 * Each public object, interface and union has an API version under its own name:
 * - an object is its `<Type>$OwnFields` without its hidden fields (`@serverOnly`, `@writeOnly`, relation keys) and with its relations
 *   (optional, typed with the API versions), `@computed` fields optional, and `__typename` allowed:
 *   `WithTypename<WithOptional<Omit<Product$OwnFields, "vendorId">, "reviewCount"> & { vendor?: Vendor }, "Product">`;
 * - an own field whose type differs here (it holds a union, an interface, a `@computed` field or a hidden field, at any depth) is
 *   overridden: `Override<ProductEdge$OwnFields, { node: Product }>`;
 * - a union, or an interface a field returns, requires `__typename` on each member (`WithRequiredTypename<Article, "Article"> | …`),
 *   unless the runtime resolves the member itself (`requireAbstractTypename`): `Article | …`.
 *
 * Enums, inputs and `Scalars` are re-exported from the schema types, so resolvers import every type from the generated file.
 *
 * Subclasses print the file: they wrap `definitions` for their runtime and push it in `output()`.
 */
export abstract class ResolverTypesGeneratorBase extends TypesGeneratorBase {
  readonly options: ResolverTypesOptions;
  protected useScalarsMap = true;
  protected definitions: ts.TypeElement[] = [];
  protected refs: TypeReferences = createTypeReferences();
  protected reExports = new Set<string>();
  protected apiTypes = new Map<string, ts.TypeAliasDeclaration>();
  protected sourceTypes = new Map<string, ts.TypeAliasDeclaration>();
  protected publicDefinitions: Set<string> | null = null;
  private changed = new Set<string>();

  /**
   * Whether a value of a union or an interface must say which member it is. AppSync resolves the member from `__typename` alone, so
   * the AppSync types require it; a runtime with a type resolver (graphql-yoga's `__resolveType`) does not.
   */
  protected requireAbstractTypename = true;

  /**
   * How errors name the generated types, e.g. `"the AppSync resolver types"`.
   */
  protected abstract readonly typesLabel: string;

  constructor(name: string, context: ITransformerContext, options: ResolverTypesOptions = {}) {
    super(name, context);

    this.options = {
      ...options,
      resolvers: options.resolvers ?? "declared",
    };
  }

  public init() {
    registerComputedDirective(this.context);
  }

  /**
   * Objects, interfaces and unions are referenced by their API version, declared in the generated file under the schema name.
   */
  protected _getObjectTypeName(name: string) {
    return name;
  }

  /**
   * Names the generated file declares besides the API types. A schema type with one of these names throws.
   */
  protected _getReservedNames(): string[] {
    return UTILITY_TYPES;
  }

  /**
   * A schema types name the generated file uses. Enums, inputs and `Scalars` are re-exported as they are; the parts of objects only
   * build the API versions.
   */
  protected _import(name: string, reExport: boolean) {
    this.refs.imports.add(name);

    if (reExport) {
      this.reExports.add(name);
    }
  }

  /**
   * Imports an enum or an input that a field or an argument references.
   */
  protected _importNamedType(name: string) {
    const node = this.context.document.getNode(name);

    if (
      node &&
      (isEnumNode(node) || isInputObjectNode(node)) &&
      this.publicDefinitions?.has(name)
    ) {
      this._import(name, true);
    }
  }

  private _getTypeImports() {
    const specifiers = Array.from(this.refs.imports).map((typeName) =>
      ts.factory.createImportSpecifier(false, undefined, ts.factory.createIdentifier(typeName))
    );

    return ts.factory.createImportDeclaration(
      undefined,
      ts.factory.createImportClause(
        ts.SyntaxKind.TypeKeyword,
        undefined,
        ts.factory.createNamedImports(specifiers)
      ),
      ts.factory.createStringLiteral("../schema.types.js"),
      undefined
    );
  }

  private _getTypeReExports() {
    return ts.factory.createExportDeclaration(
      undefined,
      true,
      ts.factory.createNamedExports(
        Array.from(this.reExports).map((typeName) =>
          ts.factory.createExportSpecifier(false, undefined, ts.factory.createIdentifier(typeName))
        )
      ),
      ts.factory.createStringLiteral("../schema.types.js")
    );
  }

  protected _createTypeParameter(name: string, constraint?: ts.TypeNode) {
    return ts.factory.createTypeParameterDeclaration(undefined, name, constraint);
  }

  private _createTypenameLiteral(required: boolean) {
    return ts.factory.createTypeLiteralNode([
      ts.factory.createPropertySignature(
        undefined,
        "__typename",
        required ? undefined : ts.factory.createToken(ts.SyntaxKind.QuestionToken),
        ts.factory.createTypeReferenceNode("N")
      ),
    ]);
  }

  /**
   * `WithTypename`, `WithRequiredTypename`, `WithOptional` and `Override`, exported for resolver code.
   */
  private _createUtilityTypes() {
    const T = ts.factory.createTypeReferenceNode("T");
    const K = ts.factory.createTypeReferenceNode("K");
    const U = ts.factory.createTypeReferenceNode("U");
    const string = ts.factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
    const exported = [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)];

    return [
      ts.factory.createTypeAliasDeclaration(
        exported,
        "WithTypename",
        [this._createTypeParameter("T"), this._createTypeParameter("N", string)],
        ts.factory.createIntersectionTypeNode([T, this._createTypenameLiteral(false)])
      ),
      ts.factory.createTypeAliasDeclaration(
        exported,
        "WithRequiredTypename",
        [this._createTypeParameter("T"), this._createTypeParameter("N", string)],
        ts.factory.createIntersectionTypeNode([T, this._createTypenameLiteral(true)])
      ),
      ts.factory.createTypeAliasDeclaration(
        exported,
        "WithOptional",
        [
          this._createTypeParameter("T"),
          this._createTypeParameter(
            "K",
            ts.factory.createTypeOperatorNode(ts.SyntaxKind.KeyOfKeyword, T)
          ),
        ],
        ts.factory.createIntersectionTypeNode([
          ts.factory.createTypeReferenceNode("Omit", [T, K]),
          ts.factory.createTypeReferenceNode("Partial", [
            ts.factory.createTypeReferenceNode("Pick", [T, K]),
          ]),
        ])
      ),
      ts.factory.createTypeAliasDeclaration(
        exported,
        "Override",
        [this._createTypeParameter("T"), this._createTypeParameter("U")],
        ts.factory.createIntersectionTypeNode([
          ts.factory.createTypeReferenceNode("Omit", [
            T,
            ts.factory.createTypeOperatorNode(ts.SyntaxKind.KeyOfKeyword, U),
          ]),
          U,
        ])
      ),
    ];
  }

  /**
   * The statements every resolver types file holds, in order: the schema types import and re-exports, the utility types, the API
   * types and the `<Type>$Source` types.
   */
  protected _createSharedStatements(): ts.Node[] {
    const nodes: ts.Node[] = [this._getTypeImports()];

    if (this.reExports.size > 0) {
      nodes.push(this._getTypeReExports());
    }

    nodes.push(...this._createUtilityTypes());
    nodes.push(...this.apiTypes.values());
    nodes.push(...this.sourceTypes.values());

    return nodes;
  }

  protected _print(filename: string, nodes: ts.Node[]) {
    const file = ts.createSourceFile(
      filename,
      /*sourceText*/ "",
      ts.ScriptTarget.Latest,
      /*setParentNodes*/ false,
      ts.ScriptKind.TS
    );

    const printer = ts.createPrinter({
      newLine: ts.NewLineKind.LineFeed,
      removeComments: false,
    });

    return printer.printList(ts.ListFormat.MultiLine, ts.factory.createNodeArray(nodes), file);
  }

  protected _getPublicTypes() {
    const types: PublicType[] = [];

    for (const node of this.context.document.definitions.values()) {
      if (
        this.publicDefinitions?.has(node.name) &&
        !isOperationNode(node) &&
        (isObjectNode(node) || isInterfaceNode(node) || isUnionNode(node))
      ) {
        types.push(node);
      }
    }

    return types;
  }

  /**
   * The names a union's value may take: its members, or the public types implementing an interface.
   */
  protected _getAbstractMembers(node: UnionNode | InterfaceNode) {
    return isUnionNode(node)
      ? (node.types ?? []).map((type) => type.getTypeName())
      : this._getPublicTypes()
          .filter((type) => isObjectNode(type) && type.hasInterface(node.name))
          .map((type) => type.name);
  }

  /**
   * The public types whose API version differs from the schema types' `<Type>$Full`: unions and interfaces (they require `__typename`),
   * types with `@computed` fields (optional here) or hidden fields (left out here), and every type that holds one of them, through any
   * field.
   */
  private _collectChanged(types: PublicType[]) {
    const changed = new Set<string>();

    for (const node of types) {
      if (
        isUnionNode(node) ||
        isInterfaceNode(node) ||
        node.fields?.some((field) => isComputed(field) && isPublicSchemaField(field, node)) ||
        this._getHiddenFields(node).length
      ) {
        changed.add(node.name);
      }
    }

    let growing = true;

    while (growing) {
      growing = false;

      for (const node of types) {
        if (changed.has(node.name) || isUnionNode(node)) {
          continue;
        }

        const holdsChanged = (node.fields ?? []).some(
          (field) => isPublicSchemaField(field, node) && changed.has(field.type.getTypeName())
        );

        if (holdsChanged) {
          changed.add(node.name);
          growing = true;
        }
      }
    }

    return changed;
  }

  private _checkNames() {
    for (const name of this._getReservedNames()) {
      if (this.context.document.getNode(name)) {
        throw new TransformerPluginExecutionError(
          this.name,
          `The schema declares ${name}, but ${this.typesLabel} generate ${name} as a utility type. Rename the type.`
        );
      }
    }
  }

  private _createProperty(field: FieldNode, optional: boolean) {
    this._importNamedType(field.type.getTypeName());

    return ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier(field.name),
      optional ? ts.factory.createToken(ts.SyntaxKind.QuestionToken) : undefined,
      this._createValueTypeReference(field, field.type)
    );
  }

  protected _createLiteralUnion(names: string[]) {
    return ts.factory.createUnionTypeNode(
      names.map((name) => ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(name)))
    );
  }

  /**
   * The stored fields of a public type that the client schema leaves out (`@serverOnly`, `@writeOnly`, relation keys). They are in its
   * `<Type>$OwnFields`. Hidden relation fields are not: the row holds their key, not the related object.
   */
  protected _getHiddenFields(node: ObjectNode | InterfaceNode) {
    return (node.fields ?? []).filter(
      (field) =>
        isSchemaTypeField(field, node) &&
        !isRelationField(field) &&
        !isPublicSchemaField(field, node)
    );
  }

  /**
   * `WithTypename<WithOptional<Override<Omit<T$OwnFields, "hidden">, { … }>, "computed"> & { relation?: … }, "T">`
   */
  private _createObjectVersion(node: ObjectNode | InterfaceNode) {
    const fields = (node.fields ?? []).filter((field) => isPublicSchemaField(field, node));
    const own = fields.filter((field) => !isRelationField(field));
    const relations = fields.filter((field) => isRelationField(field));
    const overridden = own.filter((field) => this.changed.has(field.type.getTypeName()));
    const computed = own.filter((field) => isComputed(field));
    const ownFields = this._getOwnFieldsTypeName(node.name);

    this._import(ownFields, false);

    for (const field of own) {
      this._importNamedType(field.type.getTypeName());
    }

    const hidden = this._getHiddenFields(node);
    let type: ts.TypeNode = ts.factory.createTypeReferenceNode(ownFields);

    if (hidden.length) {
      type = ts.factory.createTypeReferenceNode("Omit", [
        type,
        this._createLiteralUnion(hidden.map((field) => field.name)),
      ]);
    }

    if (overridden.length) {
      type = ts.factory.createTypeReferenceNode("Override", [
        type,
        ts.factory.createTypeLiteralNode(
          overridden.map((field) => this._createProperty(field, isSemanticNullable(field)))
        ),
      ]);
    }

    if (computed.length) {
      type = ts.factory.createTypeReferenceNode("WithOptional", [
        type,
        this._createLiteralUnion(computed.map((field) => field.name)),
      ]);
    }

    if (relations.length) {
      type = ts.factory.createIntersectionTypeNode([
        type,
        ts.factory.createTypeLiteralNode(
          relations.map((field) => this._createProperty(field, true))
        ),
      ]);
    }

    return ts.factory.createTypeReferenceNode("WithTypename", [
      type,
      ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(node.name)),
    ]);
  }

  /**
   * `WithRequiredTypename<A, "A"> | WithRequiredTypename<B, "B">`, over the members of a union or the public types implementing an
   * interface, or `A | B` when `requireAbstractTypename` is off (each member's own version allows `__typename`).
   */
  private _createAbstractVersion(node: UnionNode | InterfaceNode) {
    const members = this._getAbstractMembers(node);

    if (!members.length) {
      return isUnionNode(node)
        ? ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
        : this._createObjectVersion(node);
    }

    if (!this.requireAbstractTypename) {
      return ts.factory.createUnionTypeNode(
        members.map((member) => ts.factory.createTypeReferenceNode(member))
      );
    }

    return ts.factory.createUnionTypeNode(
      members.map((member) =>
        ts.factory.createTypeReferenceNode("WithRequiredTypename", [
          ts.factory.createTypeReferenceNode(member),
          ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(member)),
        ])
      )
    );
  }

  private _createApiTypes() {
    const types = this._getPublicTypes();

    this._checkNames();
    this.changed = this._collectChanged(types);

    for (const node of types) {
      const type =
        isUnionNode(node) || isInterfaceNode(node)
          ? this._createAbstractVersion(node)
          : this._createObjectVersion(node);

      this.apiTypes.set(
        node.name,
        ts.factory.createTypeAliasDeclaration(
          [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
          ts.factory.createIdentifier(node.name),
          undefined,
          type
        )
      );
    }
  }

  /**
   * The type a resolver receives as `source`: what the parent field's resolver returned. That is the API version of the parent, or
   * `<Type>$Source` when the parent has hidden fields, since a parent resolver usually returns the stored row:
   * `Product & Partial<Pick<Product$OwnFields, "vendorId">>`. They are optional whatever their nullability: the parent's result type is
   * the API version, which leaves them out, so nothing guarantees the parent returned them.
   */
  protected _getSourceTypeName(parent: ObjectNode | InterfaceNode) {
    const hidden = this._getHiddenFields(parent);

    if (!hidden.length) {
      return parent.name;
    }

    const name = getTypePartName(parent.name, "Source");

    if (!this.sourceTypes.has(name)) {
      const ownFields = this._getOwnFieldsTypeName(parent.name);

      this._import(ownFields, false);

      this.sourceTypes.set(
        name,
        ts.factory.createTypeAliasDeclaration(
          [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
          ts.factory.createIdentifier(name),
          undefined,
          ts.factory.createIntersectionTypeNode([
            ts.factory.createTypeReferenceNode(parent.name, undefined),
            ts.factory.createTypeReferenceNode("Partial", [
              ts.factory.createTypeReferenceNode("Pick", [
                ts.factory.createTypeReferenceNode(ownFields),
                this._createLiteralUnion(hidden.map((field) => field.name)),
              ]),
            ]),
          ])
        )
      );
    }

    return name;
  }

  private _createFieldSource(parent: ObjectNode | InterfaceNode) {
    return ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier("source"),
      undefined,
      isOperationNode(parent)
        ? ts.factory.createLiteralTypeNode(ts.factory.createNull())
        : ts.factory.createTypeReferenceNode(this._getSourceTypeName(parent), undefined)
    );
  }

  private _createFieldArgs(field: FieldNode) {
    if (!field.arguments || field.arguments.length === 0) {
      return ts.factory.createPropertySignature(
        undefined,
        ts.factory.createIdentifier("args"),
        undefined,
        ts.factory.createTypeReferenceNode(ts.factory.createIdentifier("Record"), [
          ts.factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
        ])
      );
    }

    const members: ts.TypeElement[] = [];

    for (const arg of field.arguments) {
      this._importNamedType(arg.type.getTypeName());

      members.push(
        ts.factory.createPropertySignature(
          undefined,
          ts.factory.createIdentifier(arg.name),
          isNullableTypeNode(arg.type)
            ? ts.factory.createToken(ts.SyntaxKind.QuestionToken)
            : undefined,
          this._createInputValueTypeReference(arg, arg.type)
        )
      );
    }

    return ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier("args"),
      undefined,
      ts.factory.createTypeLiteralNode(members)
    );
  }

  private _createFieldResult(field: FieldNode) {
    this._importNamedType(field.type.getTypeName());

    return ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier("result"),
      undefined,
      this._createValueTypeReference(field, field.type)
    );
  }

  private _createFieldDefinition(parent: ObjectNode | InterfaceNode, field: FieldNode) {
    return ts.factory.createPropertySignature(
      undefined,
      ts.factory.createIdentifier(field.name),
      undefined,
      ts.factory.createTypeLiteralNode([
        this._createFieldSource(parent),
        this._createFieldArgs(field),
        this._createFieldResult(field),
      ])
    );
  }

  public before() {
    this.definitions = [];
    this.refs = createTypeReferences();
    this.reExports.clear();
    this.apiTypes.clear();
    this.sourceTypes.clear();
    this.changed.clear();
    this.publicDefinitions = null;
  }

  public match(node: DefinitionNode): boolean {
    return (isObjectNode(node) || isInterfaceNode(node)) && !isInternal(node);
  }

  /**
   * `@computed` is for fields the API resolves that have no resolver of their own yet.
   */
  public execute(node: ObjectNode | InterfaceNode) {
    for (const field of node.fields ?? []) {
      if (!isComputed(field)) {
        continue;
      }

      const reason = isOperationNode(node)
        ? "an operation field, which always has its own resolver"
        : isRelationField(field)
          ? "a relation field, which always has its own resolver"
          : !isPublicSchemaField(field, node)
            ? "not in the public schema, so the API never resolves it"
            : null;

      if (reason) {
        throw new TransformerPluginExecutionError(
          this.name,
          `@computed on ${node.name}.${field.name}: the field is ${reason}.`
        );
      }
    }
  }

  public generate(node: ObjectNode | InterfaceNode) {
    // Collected on the first call: execute has finished, and nothing changes the document during generate.
    if (!this.publicDefinitions) {
      this.publicDefinitions = collectPublicDefinitions(this.context);
      this._import("Maybe", false);
      this._import("Scalars", true);
      this._createApiTypes();
    }

    if (!this.publicDefinitions.has(node.name)) {
      return;
    }

    const members: ts.TypeElement[] = [];

    for (const field of node.fields ?? []) {
      if (!isPublicSchemaField(field, node)) {
        continue;
      }

      if (
        this.options.resolvers === "all" ||
        isOperationNode(node) ||
        isRelationField(field) ||
        isComputed(field)
      ) {
        members.push(this._createFieldDefinition(node, field));
      }
    }

    this.definitions.push(
      ts.factory.createPropertySignature(
        undefined,
        ts.factory.createIdentifier(node.name),
        undefined,
        ts.factory.createTypeLiteralNode(members)
      )
    );
  }

  public cleanup(node: ObjectNode | InterfaceNode) {
    for (const field of node.fields ?? []) {
      field.removeDirective(ResolverDirective.COMPUTED);
    }
  }

  public after() {
    this.context.document.removeNode(ResolverDirective.COMPUTED);
  }
}
