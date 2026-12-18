import ts from "typescript";
import { ITransformerContext } from "@gqlbase/core";
import {
  DefinitionNode,
  EnumNode,
  FieldNode,
  InterfaceNode,
  isDirectiveDefinitionNode,
  isEnumNode,
  isListTypeNode,
  isObjectLike,
  isObjectNode,
  isOperationNode,
  isScalarNode,
  isInterfaceNode,
  isUnionNode,
  ObjectNode,
  UnionNode,
} from "@gqlbase/core/definition";
import {
  BaseScalar,
  createPluginFactory,
  getTypeHint,
  isInternal,
  isClientOnly,
  isModel,
  isRelationField,
  getRelationMembers,
  isSemanticNullable,
  isPrimaryKeyField,
  parseFieldRelation,
  isBelongsToRelationship,
  isManyRelationship,
  isOneRelationship,
  isRelayConnection,
  isRelayEdge,
  TypesGeneratorBase,
  createTypeReferences,
  getScope,
  type TypeReferences,
} from "@gqlbase/core/plugins";
import { TransformerPluginExecutionError } from "@gqlbase/shared/errors";
import { camelCase, pluralize, snakeCase } from "@gqlbase/shared/format";
import {
  jsonToObjectAst,
  JsonValue,
  namedImportStatement,
  printNodeList,
} from "@gqlbase/shared/codegen";
import {
  DsqlBaseSchemaGeneratorPluginOptions,
  createLocalColumnBuilder,
  createLocalColumnBuilderImport,
  isLocalColumnBuilder,
  type LocalColumnBuilderName,
  mergeOptions,
  resolveScalarDataType,
  resolveTypeHintDataType,
  ScalarConfig,
} from "./DsqlBaseSchemaGeneratorPlugin.utils.js";
import { isBuildInScalar } from "@gqlbase/shared/definition";
import {
  getIndexes,
  getUniqueConstraints,
  isUnique,
  type DsqlIndexColumn,
  isDsqlBaseTable,
  DsqlBaseDirective,
  getColumnDefault,
} from "../DsqlBaseUtilsPlugin/index.js";

/** Relay's interface: every node implements it, so it is not a union of anything in particular. */
const NODE_INTERFACE = "Node";

/**
 * Generates dsqlbase schema definitions from GraphQL type definitions.
 */

export class DsqlBaseSchemaGeneratorPlugin extends TypesGeneratorBase {
  private _columnEnums: Set<string> | null = null;
  private _keyTargets: Map<string, Map<string, ObjectNode | null>> | null = null;
  private _discriminators: Map<string, Map<string, string[]>> | null = null;
  private _unions: ts.Node[] = [];
  // Union alias → the fields it declares as shared.
  private _unionColumns = new Map<string, Set<string>>();
  private _usesSql = false;
  private _options: DsqlBaseSchemaGeneratorPluginOptions;

  private _imports = new Set<string>();
  private _localBuilders = new Set<LocalColumnBuilderName>();
  private _typeRefs: TypeReferences = createTypeReferences();

  private _enums: ts.Node[] = [];
  private _tables: ts.Node[] = [];
  private _relations: ts.Node[] = [];

  constructor(context: ITransformerContext, options: DsqlBaseSchemaGeneratorPluginOptions = {}) {
    super("DsqlBaseSchemaGeneratorPlugin", context);
    this._options = mergeOptions(options);
  }

  private _chainCallExp(
    expr: ts.Expression,
    method: string,
    args: ts.Expression[] = [],
    typeArgs: ts.TypeNode[] | undefined = undefined
  ): ts.Expression {
    return ts.factory.createCallExpression(
      ts.factory.createPropertyAccessExpression(expr, ts.factory.createIdentifier(method)),
      typeArgs,
      args
    );
  }

  private _callExp(name: string, args: ts.Expression[] = []): ts.Expression {
    return ts.factory.createCallExpression(ts.factory.createIdentifier(name), undefined, args);
  }

  private _exportExp(name: string, initializer: ts.Expression): ts.VariableStatement {
    return ts.factory.createVariableStatement(
      [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      ts.factory.createVariableDeclarationList(
        [ts.factory.createVariableDeclaration(name, undefined, undefined, initializer)],
        ts.NodeFlags.Const
      )
    );
  }

  private _shouldSkipField(field: FieldNode): boolean {
    return isInternal(field) || isClientOnly(field) || isRelationField(field);
  }

  /**
   * Enums that back a column: a non-list field of a stored model. A list of enums is an `array()` column typed with the
   * enum's TS type, so it needs no `$enum`.
   */
  private _collectColumnEnums() {
    const enums = new Set<string>();

    for (const node of this.context.document.definitions.values()) {
      if (!isObjectNode(node) || !isDsqlBaseTable(node, this.context.options)) continue;

      for (const field of node.fields ?? []) {
        if (this._shouldSkipField(field) || isListTypeNode(field.type)) continue;

        const target = this.context.document.getNode(field.type.getTypeName());

        if (target && isEnumNode(target)) {
          enums.add(target.name);
        }
      }
    }

    return enums;
  }

  private _generateEnum(definition: EnumNode) {
    if (!definition.values?.length) {
      throw new TransformerPluginExecutionError(
        this.name,
        `Enum type ${definition.name} must have at least one value.`
      );
    }

    this._imports.add("$enum");

    const enumDbName = snakeCase(definition.name, "enum");
    const enumVarName = camelCase(definition.name, "enum");
    const values = definition.values.map((v) => ts.factory.createStringLiteral(v.name));

    const initializer = this._callExp("$enum", [
      ts.factory.createStringLiteral(enumDbName),
      ts.factory.createArrayLiteralExpression(values),
    ]);

    this._enums.push(this._exportExp(enumVarName, initializer));
  }

  /**
   * Per table, its relation key columns and the model whose ids each holds: a `@belongsTo` key holds its target's ids, a
   * `@hasOne` / `@hasMany` key its source's. `null` for the key of a `@belongsTo` to a union or an interface, whose
   * node is named row by row by its discriminator; a member's reverse relation onto that key does not change it.
   * Also collects each such discriminator, with the schema aliases of the members it can name.
   */
  private _collectKeyTargets() {
    const keyTargets = new Map<string, Map<string, ObjectNode | null>>();
    const discriminators = new Map<string, Map<string, string[]>>();

    const add = (holder: ObjectNode, key: string, target: ObjectNode | null) => {
      const keys = keyTargets.get(holder.name) ?? new Map<string, ObjectNode | null>();

      if (keys.get(key) !== null) {
        keys.set(key, target);
      }

      keyTargets.set(holder.name, keys);
    };

    for (const node of this.context.document.definitions.values()) {
      if (!isObjectNode(node) || !isModel(node)) continue;

      for (const field of node.fields ?? []) {
        if (!isRelationField(field)) continue;

        const target = this._resolveFieldRelationTarget(field);

        if (!isObjectNode(target) && !isUnionNode(target) && !isInterfaceNode(target)) continue;

        const relation = parseFieldRelation(node, field, target, this.context.options);

        if (!relation?.key) continue;

        if (isBelongsToRelationship(field)) {
          add(node, relation.key, isObjectNode(target) ? target : null);

          if (relation.discriminator) {
            const fields = discriminators.get(node.name) ?? new Map<string, string[]>();
            fields.set(
              relation.discriminator,
              getRelationMembers(this.context.document, target).map((member) =>
                this._tableAlias(member)
              )
            );
            discriminators.set(node.name, fields);
          }

          continue;
        }

        for (const holder of getRelationMembers(this.context.document, target)) {
          add(holder, relation.key, node);
        }
      }
    }

    this._discriminators = discriminators;

    return keyTargets;
  }

  private _tableAlias(node: { name: string }): string {
    return pluralize(camelCase(node.name));
  }

  /**
   * A dsqlbase node: a table whose primary key is a `GUID`, so ids name it by its schema alias.
   */
  private _isNode(node: ObjectNode): boolean {
    return (
      isDsqlBaseTable(node, this.context.options) &&
      node.getField("id")?.type.getTypeName() === BaseScalar.GUID
    );
  }

  /**
   * The column for a relation key or a `GUID` field, or `null` to resolve it as usual. A key holding a node's ids is
   * `guid(col)` whatever its own type, so the pair agrees: dsqlbase names its ids through the relation. A key to
   * a `GUID` model in another data source is `text`: that source owns its ids, so the column keeps one as it is given.
   * The `GUID` key of a `@belongsTo` to a union or an interface is a keyless `guid`, and its discriminator a `text` typed
   * with the member aliases. `GUID` identifies models, so any other `GUID` field throws.
   */
  private _keyColumn(node: ObjectNode, field: FieldNode, columnName: string): ts.Expression | null {
    const isGuid = field.type.getTypeName() === BaseScalar.GUID;
    const keys = (this._keyTargets ??= this._collectKeyTargets()).get(node.name);

    if (keys?.has(field.name)) {
      const target = keys.get(field.name);

      if (target && this._isNode(target)) {
        this._imports.add("guid");

        return this._callExp("guid", [ts.factory.createStringLiteral(columnName)]);
      }

      if (
        target &&
        !isDsqlBaseTable(target, this.context.options) &&
        target.getField("id")?.type.getTypeName() === BaseScalar.GUID
      ) {
        this._imports.add("text");
        return this._callExp("text", [ts.factory.createStringLiteral(columnName)]);
      }

      // A key a discriminator names row by row: keyless, so dsqlbase wraps each id with the member it points at.
      if (target === null && isGuid) {
        this._imports.add("guid");
        return this._callExp("guid", [ts.factory.createStringLiteral(columnName)]);
      }

      return null;
    }

    const members = this._discriminators?.get(node.name)?.get(field.name);

    if (members) {
      this._imports.add("text");

      return this._chainCallExp(
        this._callExp("text", [ts.factory.createStringLiteral(columnName)]),
        "$type",
        [],
        [
          ts.factory.createUnionTypeNode(
            members.map((alias) =>
              ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(alias))
            )
          ),
        ]
      );
    }

    if (isGuid && !isPrimaryKeyField(field)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${node.name}.${field.name} is a GUID, which identifies a model: only a model's id and relation keys can be GUID. Use UUID or ID.`
      );
    }

    return null;
  }

  private _resolveScalarColumnType(typeName: string): ScalarConfig {
    let columnType = resolveScalarDataType(typeName, this._options?.scalarMap);

    if (!columnType) {
      const typeNode = this.context.document.getNodeOrThrow(typeName);

      if (isScalarNode(typeNode)) {
        const hint = getTypeHint(typeNode);
        columnType = resolveTypeHintDataType(hint);
      }
    }

    if (!columnType) {
      throw new TransformerPluginExecutionError(
        this.name,
        `Unsupported scalar type "${typeName}". Please provide a mapping via options.scalarMap or ensure the scalar has a valid @gqlbase_typehint.`
      );
    }

    return columnType;
  }

  private _resolveScalarDataType(typeName: string, columnName: string): ts.Expression {
    const columnType = this._resolveScalarColumnType(typeName);

    if (isLocalColumnBuilder(columnType.dataType)) {
      this._localBuilders.add(columnType.dataType);
    } else {
      this._imports.add(columnType.dataType);
    }

    const args: ts.Expression[] = [ts.factory.createStringLiteral(columnName)];

    if (columnType.options) {
      args.push(jsonToObjectAst(columnType.options as JsonValue));
    }

    return this._callExp(columnType.dataType, args);
  }

  private _applyColumnConstraints(column: ts.Expression, field: FieldNode): ts.Expression {
    let expression = column;

    if (isPrimaryKeyField(field)) {
      expression = this._chainCallExp(expression, "primaryKey");
      expression = this._chainCallExp(expression, "defaultRandom");
      return expression;
    }

    if (!isSemanticNullable(field)) {
      expression = this._chainCallExp(expression, "notNull");
    }

    if (isUnique(field)) {
      expression = this._chainCallExp(expression, "unique");
    }

    return this._applyColumnDefaults(expression, field);
  }

  /**
   * The builder a column expression starts from: `guid` for `guid("id").notNull()`, `statusEnum` for an enum column.
   */
  private _columnBuilder(column: ts.Expression): string | undefined {
    let expression = column;

    while (ts.isCallExpression(expression) || ts.isPropertyAccessExpression(expression)) {
      expression = expression.expression;
    }

    return ts.isIdentifier(expression) ? expression.text : undefined;
  }

  /**
   * A TypeScript expression from `@default`, emitted as written. Parsed here, so a syntax error fails the transform rather
   * than the generated file; whether it fits the column is left to the generated file's typecheck.
   */
  private _codeExpression(field: FieldNode, argument: string, code: string): ts.Expression {
    const source = `(${code});`;
    const { diagnostics = [] } = ts.transpileModule(source, { reportDiagnostics: true });
    const statements = ts.createSourceFile("default.ts", source, ts.ScriptTarget.Latest).statements;

    if (diagnostics.length > 0 || statements.length !== 1) {
      const reason = diagnostics.length
        ? ts.flattenDiagnosticMessageText(diagnostics[0].messageText, " ")
        : "it is not one expression";

      throw new TransformerPluginExecutionError(
        this.name,
        `@default(${argument}:) on ${field.name} is not a TypeScript expression (${reason}): ${code}`
      );
    }

    return ts.factory.createIdentifier(code);
  }

  /**
   * `@defaultNow` → `.defaultNow()` on a `timestamp` column, `@defaultRandom` → `.defaultRandom()` on a `uuid` or `guid`
   * column, and `@default` → `.default(<value>)`, `.$onCreate(<onCreate>)`, `.$onUpdate(<onUpdate>)`.
   */
  private _applyColumnDefaults(column: ts.Expression, field: FieldNode): ts.Expression {
    const builder = this._columnBuilder(column);
    const columnDefault = getColumnDefault(field);
    let expression = column;

    if (field.hasDirective(DsqlBaseDirective.DEFAULT_NOW)) {
      if (builder !== "timestamp") {
        throw new TransformerPluginExecutionError(
          this.name,
          `@defaultNow on ${field.name} needs a timestamp column (DateTime, Timestamp); its column is ${builder ?? "not a scalar"}.`
        );
      }

      expression = this._chainCallExp(expression, "defaultNow");
    }

    if (field.hasDirective(DsqlBaseDirective.DEFAULT_RANDOM)) {
      if (builder !== "uuid" && builder !== "guid") {
        throw new TransformerPluginExecutionError(
          this.name,
          `@defaultRandom on ${field.name} needs a uuid or guid column (ID, UUID, GUID); its column is ${builder ?? "not a scalar"}.`
        );
      }

      expression = this._chainCallExp(expression, "defaultRandom");
    }

    if (columnDefault?.value) {
      expression = this._chainCallExp(expression, "default", [
        this._codeExpression(field, "value", columnDefault.value),
      ]);
    }

    if (columnDefault?.onCreate) {
      expression = this._chainCallExp(expression, "$onCreate", [
        this._codeExpression(field, "onCreate", columnDefault.onCreate),
      ]);
    }

    if (columnDefault?.onUpdate) {
      expression = this._chainCallExp(expression, "$onUpdate", [
        this._codeExpression(field, "onUpdate", columnDefault.onUpdate),
      ]);
    }

    return expression;
  }

  /**
   * The column for a field of a table, with its constraints and defaults.
   */
  private _generateColumn(node: ObjectNode, field: FieldNode): ts.Expression {
    const { column, type } = this._baseColumn(node, field);
    const constrained = this._applyColumnConstraints(column, field);

    return type ? this._chainCallExp(constrained, "$type", [], [type]) : constrained;
  }

  /**
   * The builder call a field's column starts from (`text("title")`, `statusEnum.column("status")`), and the type a `jsonb`
   * column is narrowed to with `.$type<T>()`, without constraints or defaults: what a union declares for a shared field.
   */
  private _baseColumn(
    node: ObjectNode,
    field: FieldNode
  ): { column: ts.Expression; type?: ts.TypeNode } {
    const fieldTypeName = field.type.getTypeName();
    const columnName = snakeCase(field.name);
    const keyColumn = this._keyColumn(node, field, columnName);

    if (keyColumn) {
      return { column: keyColumn };
    }

    const typeDef = this.context.document.getNode(fieldTypeName);

    // A list is a `jsonb` array, whatever its items.
    if (isListTypeNode(field.type)) {
      this._imports.add("array");

      const column = this._callExp("array", [ts.factory.createStringLiteral(columnName)]);

      if (isBuildInScalar(fieldTypeName) || (typeDef && isScalarNode(typeDef))) {
        const columnType = this._resolveScalarColumnType(fieldTypeName);

        return {
          column,
          type: ts.factory.createArrayTypeNode(ts.factory.createTypeReferenceNode(columnType.type)),
        };
      }

      if (!typeDef) {
        throw new TransformerPluginExecutionError(
          this.name,
          `Type "${fieldTypeName}" for field "${field.name}" not found in document.`
        );
      }

      this._referenceType(fieldTypeName, this._typeRefs);

      return {
        column,
        type: ts.factory.createArrayTypeNode(this._createNamedTypeNode(fieldTypeName)),
      };
    }

    if (isBuildInScalar(fieldTypeName)) {
      return { column: this._resolveScalarDataType(fieldTypeName, columnName) };
    }

    if (!typeDef) {
      throw new TransformerPluginExecutionError(
        this.name,
        `Type "${fieldTypeName}" for field "${field.name}" not found in document.`
      );
    }

    if (isScalarNode(typeDef)) {
      return { column: this._resolveScalarDataType(fieldTypeName, columnName) };
    }

    if (isEnumNode(typeDef)) {
      const enumName = camelCase(fieldTypeName, "enum");

      return {
        column: this._chainCallExp(ts.factory.createIdentifier(enumName), "column", [
          ts.factory.createStringLiteral(columnName),
        ]),
      };
    }

    // Any other object, interface or union is a `jsonb` document.
    if (isObjectLike(typeDef) && !isModel(typeDef) && !isOperationNode(typeDef)) {
      this._imports.add("record");
      this._referenceType(fieldTypeName, this._typeRefs);

      return {
        column: this._callExp("record", [ts.factory.createStringLiteral(columnName)]),
        type: this._createNamedTypeNode(fieldTypeName),
      };
    }

    throw new TransformerPluginExecutionError(
      this.name,
      `Unsupported field type "${fieldTypeName}" for field "${field.name}".`
    );
  }

  private _resolveFieldRelationTarget(field: FieldNode): DefinitionNode {
    const target = this.context.document.getNodeOrThrow(field.type.getTypeName());

    if (isBelongsToRelationship(field) || isOneRelationship(field)) {
      return target;
    }

    if (isManyRelationship(field)) {
      if (!isObjectNode(target)) {
        return target;
      }

      if (isRelayConnection(target)) {
        const edgeTypeName = target.getField("edges")?.type.getTypeName();

        if (edgeTypeName) {
          const edgeNode = this.context.document.getNodeOrThrow(edgeTypeName);

          if (isObjectNode(edgeNode) && isRelayEdge(edgeNode)) {
            const nodeTypeName = edgeNode.getField("node")?.type.getTypeName();

            if (nodeTypeName) {
              return this.context.document.getNodeOrThrow(nodeTypeName);
            }
          }
        }
      }
    }

    return target;
  }

  private _columnAccess(tableVarName: string, column: string): ts.Expression {
    return ts.factory.createPropertyAccessExpression(
      ts.factory.createPropertyAccessExpression(
        ts.factory.createIdentifier(tableVarName),
        ts.factory.createIdentifier("columns")
      ),
      ts.factory.createIdentifier(column)
    );
  }

  /**
   * The members of an interface or a union when every one is a table of this source, or `null`: a union of anything else
   * is resolved elsewhere, and `Node` stands for every node.
   */
  private _unionMembers(target: InterfaceNode | UnionNode): ObjectNode[] | null {
    if (target.name === NODE_INTERFACE || isInternal(target)) {
      return null;
    }

    const members = getRelationMembers(this.context.document, target);

    return members.length &&
      members.every((member) => isDsqlBaseTable(member, this.context.options))
      ? members
      : null;
  }

  /**
   * The fields a union declares: those every member stores in the same column, relation keys included, whether the
   * union is a GraphQL union or an interface. Each is the column's builder call, `.notNull()` when every member's is.
   */
  private _sharedColumns(members: ObjectNode[]): ts.PropertyAssignment[] {
    const printer = ts.createPrinter();
    const sourceFile = ts.createSourceFile("", "", ts.ScriptTarget.Latest);
    const print = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, sourceFile);
    const names = members[0]?.fields ?? [];
    const shared: ts.PropertyAssignment[] = [];

    for (const { name } of names) {
      const fields = members.map((member) => member.getField(name));

      if (fields.some((field) => !field || this._shouldSkipField(field))) continue;

      const columns = members.map((member, index) =>
        this._baseColumn(member, fields[index] as FieldNode)
      );
      const printed = new Set(
        columns.map(({ column, type }) => `${print(column)}<${type ? print(type) : ""}>`)
      );

      if (printed.size !== 1) continue;

      const [{ column, type }] = columns;
      let expression = column;

      if (
        fields.every(
          (field) =>
            isPrimaryKeyField(field as FieldNode) || !isSemanticNullable(field as FieldNode)
        )
      ) {
        expression = this._chainCallExp(expression, "notNull");
      }

      if (type) {
        expression = this._chainCallExp(expression, "$type", [], [type]);
      }

      shared.push(ts.factory.createPropertyAssignment(name, expression));
    }

    return shared;
  }

  /**
   * `export const <alias> = union("<alias>", { members: { ... }, columns: { ... } })`, once per interface or union whose
   * members are all tables of this source.
   */
  private _declareUnion(target: InterfaceNode | UnionNode, members: ObjectNode[]): string {
    const alias = this._tableAlias(target);

    if (this._unionColumns.has(alias)) {
      return alias;
    }

    if (
      Array.from(this.context.document.definitions.values()).some(
        (definition) =>
          isObjectNode(definition) &&
          isDsqlBaseTable(definition, this.context.options) &&
          this._tableAlias(definition) === alias
      )
    ) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${target.name} would be exported as "${alias}", which is already a table's schema alias. Rename one of them.`
      );
    }

    const columns = this._sharedColumns(members);

    this._imports.add("union");
    this._unionColumns.set(
      alias,
      new Set(columns.map((column) => (column.name as ts.Identifier).text))
    );
    this._unions.push(
      this._exportExp(
        alias,
        this._callExp("union", [
          ts.factory.createStringLiteral(alias),
          ts.factory.createObjectLiteralExpression(
            [
              ts.factory.createPropertyAssignment(
                "members",
                ts.factory.createObjectLiteralExpression(
                  members.map((member) =>
                    ts.factory.createShorthandPropertyAssignment(this._tableAlias(member))
                  )
                )
              ),
              ts.factory.createPropertyAssignment(
                "columns",
                ts.factory.createObjectLiteralExpression(columns, true)
              ),
            ],
            true
          ),
        ])
      )
    );

    return alias;
  }

  /**
   * A relation's `to` on a union: the union's shared field when it declares one, otherwise the field on each member.
   */
  private _unionTargetColumns(unionVarName: string, members: ObjectNode[], field: string) {
    if (this._unionColumns.get(unionVarName)?.has(field)) {
      return ts.factory.createArrayLiteralExpression([this._columnAccess(unionVarName, field)]);
    }

    return ts.factory.createObjectLiteralExpression(
      members.map((member) => {
        const memberVarName = this._tableAlias(member);

        return ts.factory.createPropertyAssignment(
          memberVarName,
          ts.factory.createArrayLiteralExpression([this._columnAccess(memberVarName, field)])
        );
      })
    );
  }

  /**
   * A relation to a union or an interface: a dsqlbase `union()` of its members. A `@belongsTo` stores the key and the
   * discriminator naming the member; a `@hasOne` / `@hasMany` finds its key on each member. `null` when a member is not
   * a table of this source: the relation is resolved elsewhere, as for an object target in another data source.
   */
  private _generatePolymorphicRelation(
    node: ObjectNode,
    field: FieldNode,
    target: InterfaceNode | UnionNode,
    tableVarName: string
  ): ts.Expression | null {
    const members = this._unionMembers(target);
    const relation = parseFieldRelation(node, field, target, this.context.options);

    if (!relation?.key || !members) {
      return null;
    }

    const unionVarName = this._declareUnion(target, members);

    if (isBelongsToRelationship(field) && relation.discriminator) {
      this._imports.add("belongsTo");

      return this._callExp("belongsTo", [
        ts.factory.createIdentifier(unionVarName),
        ts.factory.createObjectLiteralExpression(
          [
            ts.factory.createPropertyAssignment(
              "from",
              ts.factory.createArrayLiteralExpression([
                this._columnAccess(tableVarName, relation.key),
              ])
            ),
            ts.factory.createPropertyAssignment(
              "to",
              this._unionTargetColumns(unionVarName, members, "id")
            ),
            ts.factory.createPropertyAssignment(
              "discriminator",
              this._columnAccess(tableVarName, relation.discriminator)
            ),
          ],
          true
        ),
      ]);
    }

    const type = isManyRelationship(field) ? "hasMany" : "hasOne";
    this._imports.add(type);

    return this._callExp(type, [
      ts.factory.createIdentifier(unionVarName),
      ts.factory.createObjectLiteralExpression(
        [
          ts.factory.createPropertyAssignment(
            "from",
            ts.factory.createArrayLiteralExpression([this._columnAccess(tableVarName, "id")])
          ),
          ts.factory.createPropertyAssignment(
            "to",
            this._unionTargetColumns(unionVarName, members, relation.key)
          ),
        ],
        true
      ),
    ]);
  }

  private _generateFieldRelation(
    type: string,
    sourceTableName: string,
    targetTableName: string,
    sourceField: string,
    targetField: string
  ): ts.Expression {
    return this._callExp(type, [
      ts.factory.createIdentifier(targetTableName),
      ts.factory.createObjectLiteralExpression(
        [
          ts.factory.createPropertyAssignment(
            ts.factory.createIdentifier("from"),
            ts.factory.createArrayLiteralExpression([
              ts.factory.createPropertyAccessExpression(
                ts.factory.createPropertyAccessExpression(
                  ts.factory.createIdentifier(sourceTableName),
                  ts.factory.createIdentifier("columns")
                ),
                ts.factory.createIdentifier(sourceField)
              ),
            ])
          ),
          ts.factory.createPropertyAssignment(
            ts.factory.createIdentifier("to"),
            ts.factory.createArrayLiteralExpression([
              ts.factory.createPropertyAccessExpression(
                ts.factory.createPropertyAccessExpression(
                  ts.factory.createIdentifier(targetTableName),
                  ts.factory.createIdentifier("columns")
                ),
                ts.factory.createIdentifier(targetField)
              ),
            ])
          ),
        ],
        true
      ),
    ]);
  }

  private _generateRelations(node: ObjectNode, tableVarName: string) {
    const relations: ts.PropertyAssignment[] = [];

    for (const field of node.fields ?? []) {
      if (isClientOnly(field) || !isRelationField(field)) {
        continue;
      }

      const target = this._resolveFieldRelationTarget(field);

      if (isUnionNode(target) || isInterfaceNode(target)) {
        const relation = this._generatePolymorphicRelation(node, field, target, tableVarName);

        if (relation) {
          relations.push(ts.factory.createPropertyAssignment(field.name, relation));
        }

        continue;
      }

      if (!isModel(target)) {
        throw new TransformerPluginExecutionError(
          this.name,
          `Relation field "${field.name}" on type "${node.name}" must reference a model object type. Found "${target.name}" of kind "${target.kind}".`
        );
      }

      // Keyed as usual, but the target is stored in another data source: there is no table to relate to.
      if (!isDsqlBaseTable(target, this.context.options)) {
        continue;
      }

      const relation = parseFieldRelation(node, field, target, this.context.options);
      const targetTableVarName = pluralize(camelCase(target.name));

      if (!relation?.key) {
        throw new TransformerPluginExecutionError(
          this.name,
          `Unable to parse relation for field "${field.name}" on type "${node.name}". Ensure the field references a valid model and follows supported relation patterns.`
        );
      }

      if (isBelongsToRelationship(field)) {
        this._imports.add("belongsTo");

        relations.push(
          ts.factory.createPropertyAssignment(
            field.name,
            this._generateFieldRelation(
              "belongsTo",
              tableVarName,
              targetTableVarName,
              relation.key,
              "id"
            )
          )
        );
      }

      if (isOneRelationship(field)) {
        this._imports.add("hasOne");

        relations.push(
          ts.factory.createPropertyAssignment(
            field.name,
            this._generateFieldRelation(
              "hasOne",
              tableVarName,
              targetTableVarName,
              "id",
              relation.key
            )
          )
        );
      }

      if (isManyRelationship(field)) {
        this._imports.add("hasMany");

        relations.push(
          ts.factory.createPropertyAssignment(
            field.name,
            this._generateFieldRelation(
              "hasMany",
              tableVarName,
              targetTableVarName,
              "id",
              relation.key
            )
          )
        );
      }
    }

    if (relations.length) {
      this._imports.add("relations");

      const relation = this._callExp("relations", [
        ts.factory.createIdentifier(tableVarName),
        ts.factory.createObjectLiteralExpression(relations, true),
      ]);

      this._relations.push(this._exportExp(camelCase(node.name, "relations"), relation));
    }
  }

  /**
   * `(c) => [c.a, c.b]`: the column callback the dsqlbase table builders take.
   */
  private _columnsCallback(columns: ts.Expression[]): ts.ArrowFunction {
    return ts.factory.createArrowFunction(
      undefined,
      undefined,
      [ts.factory.createParameterDeclaration(undefined, undefined, "c")],
      undefined,
      ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
      ts.factory.createArrayLiteralExpression(columns)
    );
  }

  /**
   * `c.<field>`: a column in the callback the table builders take.
   */
  private _columnRef(field: string): ts.Expression {
    return ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier("c"), field);
  }

  private _indexColumnRef(column: DsqlIndexColumn): ts.Expression {
    let expression = this._columnRef(column.field);

    if (column.nulls) {
      expression = this._chainCallExp(
        expression,
        column.nulls === "FIRST" ? "nullsFirst" : "nullsLast"
      );
    }

    return expression;
  }

  /**
   * One statement per `@index` and `@unique(fields:)`, after the table: the builders return the index or constraint, not
   * the table, so they cannot be chained onto `table(...)`.
   */
  private _generateTableConstraints(node: ObjectNode, tableVarName: string) {
    const table = ts.factory.createIdentifier(tableVarName);

    for (const index of getIndexes(node)) {
      const args: ts.Expression[] = [ts.factory.createStringLiteral(index.name)];

      if (index.unique) {
        args.push(
          ts.factory.createObjectLiteralExpression([
            ts.factory.createPropertyAssignment("unique", ts.factory.createTrue()),
          ])
        );
      }

      let expression = this._chainCallExp(this._chainCallExp(table, "index", args), "columns", [
        this._columnsCallback(index.columns.map((column) => this._indexColumnRef(column))),
      ]);

      if (index.include?.length) {
        expression = this._chainCallExp(expression, "include", [
          this._columnsCallback(index.include.map((field) => this._columnRef(field))),
        ]);
      }

      if (index.distinctNulls !== undefined && index.distinctNulls !== null) {
        expression = this._chainCallExp(expression, "distinctNulls", [
          index.distinctNulls ? ts.factory.createTrue() : ts.factory.createFalse(),
        ]);
      }

      this._tables.push(ts.factory.createExpressionStatement(expression));
    }

    for (const fields of getUniqueConstraints(node)) {
      this._tables.push(
        ts.factory.createExpressionStatement(
          this._chainCallExp(table, "unique", [
            this._columnsCallback(fields.map((field) => this._columnRef(field))),
          ])
        )
      );
    }
  }

  /**
   * A tenancy claim's column: filled from the request's claims on every insert, `sql.claim("<claim>")`, and never written
   * by the client (`.readOnly()`), as the claim is not part of the API.
   */
  private _claimColumn(node: ObjectNode, field: FieldNode, column: ts.Expression): ts.Expression {
    if (getColumnDefault(field)?.onCreate) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${node.name}.${field.name} is a tenancy claim, which is filled from the request's claims on create. Remove its @default(onCreate:).`
      );
    }

    this._usesSql = true;

    return this._chainCallExp(this._chainCallExp(column, "readOnly"), "$onCreate", [
      ts.factory.createIdentifier(`() => sql.claim(${JSON.stringify(field.name)})`),
    ]);
  }

  /**
   * The row policies of a table in a tenancy scope with claims: a restrictive `<scope>_isolation`, every claim column equal
   * to the request's claim, and a permissive `<scope>_access` that lets it through. dsqlbase denies a command no
   * permissive policy covers, so without the second the table would refuse everything; with it, a policy added by hand
   * can only narrow access further.
   */
  private _generatePolicies(node: ObjectNode, tableVarName: string) {
    const scope = getScope(node, this.context.options);

    if (!scope) {
      return;
    }

    const condition = Object.keys(scope.claims)
      .map((claim) => `\${t.${claim}} = \${sql.claim(${JSON.stringify(claim)})}`)
      .join(" AND ");
    const policy = (name: string, properties: ts.PropertyAssignment[]) =>
      ts.factory.createExpressionStatement(
        this._chainCallExp(ts.factory.createIdentifier(tableVarName), "policy", [
          ts.factory.createStringLiteral(snakeCase(scope.name, name)),
          ts.factory.createObjectLiteralExpression(properties, true),
        ])
      );

    this._usesSql = true;
    this._tables.push(
      policy("isolation", [
        ts.factory.createPropertyAssignment("as", ts.factory.createStringLiteral("restrictive")),
        ts.factory.createPropertyAssignment(
          "using",
          ts.factory.createIdentifier(`(t) => sql\`${condition}\``)
        ),
      ]),
      policy("access", [
        ts.factory.createPropertyAssignment("using", ts.factory.createIdentifier("sql`true`")),
      ])
    );
  }

  private _generateTable(node: ObjectNode) {
    this._imports.add("table");

    const tableName = pluralize(snakeCase(node.name));
    const tableVarName = pluralize(camelCase(node.name));
    const claims = getScope(node, this.context.options)?.claims ?? {};

    const columns: ts.ObjectLiteralElementLike[] = [];

    for (const field of node.fields ?? []) {
      if (this._shouldSkipField(field)) {
        continue;
      }

      const column = this._generateColumn(node, field);

      columns.push(
        ts.factory.createPropertyAssignment(
          field.name,
          field.name in claims ? this._claimColumn(node, field, column) : column
        )
      );
    }

    // `__typename` on every row's `$$meta`: `$$key` names the schema alias, a resolver returns the type name.
    const tableDef = this._chainCallExp(
      this._callExp("table", [
        ts.factory.createStringLiteral(tableName),
        ts.factory.createObjectLiteralExpression(columns, true),
      ]),
      "meta",
      [
        ts.factory.createObjectLiteralExpression([
          // `as const`: `meta()` does not keep literal types, and the typename narrows the row.
          ts.factory.createPropertyAssignment(
            "__typename",
            ts.factory.createAsExpression(
              ts.factory.createStringLiteral(node.name),
              ts.factory.createTypeReferenceNode("const")
            )
          ),
        ]),
      ]
    );

    this._tables.push(this._exportExp(tableVarName, tableDef));
    this._generateTableConstraints(node, tableVarName);
    this._generatePolicies(node, tableVarName);
    this._generateRelations(node, tableVarName);
  }

  public before() {
    this._columnEnums = null;
    this._keyTargets = null;
    this._discriminators = null;
    this._unions = [];
    this._unionColumns.clear();
    this._usesSql = false;
    this._enums = [];
    this._tables = [];
    this._relations = [];
    this._imports.clear();
    this._localBuilders.clear();
    this._typeRefs = createTypeReferences();
  }

  public match(node: DefinitionNode): boolean {
    return (
      !isOperationNode(node) &&
      !isInternal(node) &&
      !isScalarNode(node) &&
      !isDirectiveDefinitionNode(node)
    );
  }

  public generate(definition: DefinitionNode) {
    if (isEnumNode(definition)) {
      // Collected on the first call: execute has finished, and nothing changes the document during generate.
      this._columnEnums ??= this._collectColumnEnums();

      return this._columnEnums.has(definition.name) ? this._generateEnum(definition) : undefined;
    }

    // A client-only model is never stored, and a model in another data source is stored elsewhere.
    if (isObjectNode(definition) && isDsqlBaseTable(definition, this.context.options)) {
      return this._generateTable(definition);
    }

    // Every interface and union of tables is a dsqlbase union, whether a relation targets it or not.
    if (isUnionNode(definition) || isInterfaceNode(definition)) {
      const members = this._unionMembers(definition);

      if (members) {
        this._declareUnion(definition, members);
      }
    }
  }

  public output() {
    const importNodes: ts.Node[] = [];

    const imports = Array.from(this._imports);
    const reExports = Array.from(this._typeRefs.imports);

    if (imports.length > 0) {
      importNodes.push(namedImportStatement("dsqlbase/schema", imports));
    }

    if (this._usesSql) {
      importNodes.push(namedImportStatement("dsqlbase", ["sql"]));
    }

    if (this._localBuilders.size > 0) {
      importNodes.push(createLocalColumnBuilderImport());
    }

    if (reExports.length > 0) {
      importNodes.push(namedImportStatement("../schema.types.js", reExports, true));
    }

    if (reExports.length > 0) {
      importNodes.push(
        ts.factory.createExportDeclaration(
          undefined,
          true,
          ts.factory.createNamedExports(
            reExports.map((name) =>
              ts.factory.createExportSpecifier(false, undefined, ts.factory.createIdentifier(name))
            )
          ),
          ts.factory.createStringLiteral("../schema.types.js")
        )
      );
    }

    const content = printNodeList(
      ts.factory.createNodeArray([
        ...importNodes,
        ts.factory.createIdentifier("\n"),
        ...Array.from(this._localBuilders, createLocalColumnBuilder),
        ...this._enums,
        ...this._tables,
        ...this._unions,
        ...this._relations,
      ])
    );

    this.context.files.push({
      type: "ts",
      path: "dsqlbase/schema.ts",
      filename: "schema.ts",
      content,
    });

    return this._options.emitOutput ? { dsqlBaseSchema: content } : {};
  }
}

export const dsqlbaseSchemaGeneratorPlugin = createPluginFactory(DsqlBaseSchemaGeneratorPlugin);
