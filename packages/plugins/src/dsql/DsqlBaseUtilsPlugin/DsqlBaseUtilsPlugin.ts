import { ITransformerContext, TransformerPluginBase } from "@gqlbase/core";
import {
  DefinitionNode,
  DirectiveDefinitionNode,
  FieldNode,
  InterfaceNode,
  isInterfaceNode,
  EnumNode,
  DirectiveNode,
  InputObjectNode,
  InputValueNode,
  isListTypeNode,
  isObjectNode,
  isScalarNode,
  isEnumNode,
  ListTypeNode,
  NamedTypeNode,
  NonNullTypeNode,
  ObjectNode,
  ValueNode,
} from "@gqlbase/core/definition";
import {
  createPluginFactory,
  InternalDirective,
  isClientOnly,
  isInternal,
  isPrimaryKeyField,
  isRelationField,
} from "@gqlbase/core/plugins";
import { isBuildInScalar } from "@gqlbase/shared/definition";
import { TransformerPluginExecutionError } from "@gqlbase/shared/errors";
import {
  DSQL_INDEX_COLUMN,
  DSQL_NULLS_ORDER,
  DSQLBASE_DATA_SOURCE_TYPE,
  DsqlBaseDirective,
  getIndexes,
  isDsqlBaseTable,
  getUniqueConstraints,
  getColumnDefault,
} from "./DsqlBaseUtilsPlugin.utils.js";

/**
 * Declares the dsqlbase table directives: indexes and unique constraints, mirroring the dsqlbase schema builders.
 *
 * @definition
 * ```graphql
 * enum DsqlNullsOrder { FIRST LAST }
 * input DsqlIndexColumn { field: String!, nulls: DsqlNullsOrder }
 *
 * directive `@index(name: String!, columns: [DsqlIndexColumn!]!, unique: Boolean = false, include: [String!], distinctNulls: Boolean)` repeatable on OBJECT
 * directive `@unique(fields: [String!])` repeatable on OBJECT | FIELD_DEFINITION
 * directive `@default(value: String, onCreate: String, onUpdate: String)` on FIELD_DEFINITION
 * directive `@defaultNow` on FIELD_DEFINITION
 * directive `@defaultRandom` on FIELD_DEFINITION
 * ```
 *
 * - `@index` → `table.index(name, { unique }).columns(...).include(...).distinctNulls(...)`
 * - `@unique` on a field → `column.unique()`; on a type, with `fields` → `table.unique((c) => [...])`
 * - `@default` → `.default(<value>)`, `.$onCreate(<onCreate>)`, `.$onUpdate(<onUpdate>)`: TypeScript, emitted as written.
 *   `@defaultNow` → `.defaultNow()` and `@defaultRandom` → `.defaultRandom()`. A field the server fills on create is
 *   marked `@gqlbase_hasDefault`, so it is optional in the model's create input.
 *
 * Defaults are checked in `normalize`, before the create inputs exist. Index fields are checked in `execute`, once
 * relation keys and tenancy claims exist: each must be a column of the table.
 */

export class DsqlBaseUtilsPlugin extends TransformerPluginBase {
  // Index name → the model declaring it. Index names are unique per schema, like Postgres index names per schema.
  private _indexNames = new Map<string, string>();

  constructor(context: ITransformerContext) {
    super("DsqlBaseUtilsPlugin", context);

    const sources = Object.entries(context.options.dataSources)
      .filter(([, source]) => source.type === DSQLBASE_DATA_SOURCE_TYPE)
      .map(([name]) => name);

    if (sources.length > 1) {
      throw new TransformerPluginExecutionError(
        this.name,
        `Only one data source can have type "${DSQLBASE_DATA_SOURCE_TYPE}"; ${sources.join(", ")} do.`
      );
    }
  }

  public init() {
    const internal = () => [DirectiveNode.create(InternalDirective.INTERNAL)];

    this.context.base
      .addNode(EnumNode.create(DSQL_NULLS_ORDER, undefined, internal(), ["FIRST", "LAST"]))
      .addNode(
        InputObjectNode.create(DSQL_INDEX_COLUMN, undefined, undefined, [
          InputValueNode.create("field", undefined, undefined, NonNullTypeNode.create("String")),
          InputValueNode.create(
            "nulls",
            undefined,
            undefined,
            NamedTypeNode.create(DSQL_NULLS_ORDER)
          ),
        ])
      )
      .addNode(
        DirectiveDefinitionNode.create(
          DsqlBaseDirective.INDEX,
          undefined,
          ["OBJECT"],
          [
            InputValueNode.create("name", undefined, undefined, NonNullTypeNode.create("String")),
            InputValueNode.create(
              "columns",
              undefined,
              undefined,
              NonNullTypeNode.create(ListTypeNode.create(NonNullTypeNode.create(DSQL_INDEX_COLUMN)))
            ),
            InputValueNode.create(
              "unique",
              undefined,
              undefined,
              NamedTypeNode.create("Boolean"),
              ValueNode.boolean(false)
            ),
            InputValueNode.create(
              "include",
              undefined,
              undefined,
              ListTypeNode.create(NonNullTypeNode.create("String"))
            ),
            InputValueNode.create(
              "distinctNulls",
              undefined,
              undefined,
              NamedTypeNode.create("Boolean")
            ),
          ],
          true
        )
      )
      .addNode(
        DirectiveDefinitionNode.create(
          DsqlBaseDirective.UNIQUE,
          undefined,
          ["OBJECT", "FIELD_DEFINITION"],
          [
            InputValueNode.create(
              "fields",
              undefined,
              undefined,
              ListTypeNode.create(NonNullTypeNode.create("String"))
            ),
          ],
          true
        )
      )
      .addNode(
        DirectiveDefinitionNode.create(
          DsqlBaseDirective.DEFAULT,
          undefined,
          ["FIELD_DEFINITION"],
          ["value", "onCreate", "onUpdate"].map((name) =>
            InputValueNode.create(name, undefined, undefined, NamedTypeNode.create("String"))
          )
        )
      )
      .addNode(
        DirectiveDefinitionNode.create(DsqlBaseDirective.DEFAULT_NOW, undefined, [
          "FIELD_DEFINITION",
        ])
      )
      .addNode(
        DirectiveDefinitionNode.create(DsqlBaseDirective.DEFAULT_RANDOM, undefined, [
          "FIELD_DEFINITION",
        ])
      );
  }

  private _hasDefaults(node: ObjectNode | InterfaceNode) {
    return (node.fields ?? []).some(
      (field) =>
        field.hasDirective(DsqlBaseDirective.DEFAULT) ||
        field.hasDirective(DsqlBaseDirective.DEFAULT_NOW) ||
        field.hasDirective(DsqlBaseDirective.DEFAULT_RANDOM)
    );
  }

  /**
   * A field's defaults are column modifiers, so the field is a column of a dsqlbase table, with at most one database
   * default. A field the server fills on create (a database default or `onCreate`) is
   * marked `@gqlbase_hasDefault`.
   */
  private _checkDefaults(node: ObjectNode, field: FieldNode) {
    const columnDefault = getColumnDefault(field);
    const now = field.hasDirective(DsqlBaseDirective.DEFAULT_NOW);
    const random = field.hasDirective(DsqlBaseDirective.DEFAULT_RANDOM);
    const where = `${node.name}.${field.name}`;

    if (!columnDefault && !now && !random) {
      return;
    }

    if (!isDsqlBaseTable(node, this.context.options)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `Column defaults apply to the fields of dsqlbase tables. ${node.name} is not one, so ${where} has no column.`
      );
    }

    if (isRelationField(field) || isClientOnly(field)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} is not a column (a relation or a @clientOnly field), so it takes no default.`
      );
    }

    if (
      columnDefault &&
      !columnDefault.value &&
      !columnDefault.onCreate &&
      !columnDefault.onUpdate
    ) {
      throw new TransformerPluginExecutionError(
        this.name,
        `@default on ${where} sets nothing: give it value, onCreate or onUpdate.`
      );
    }

    const databaseDefaults = [
      now && "@defaultNow",
      random && "@defaultRandom",
      columnDefault?.value && "@default(value:)",
    ].filter(Boolean);

    if (databaseDefaults.length > 1) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} has more than one database default (${databaseDefaults.join(", ")}). Keep one.`
      );
    }

    if (isPrimaryKeyField(field) && (now || columnDefault)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} is the primary key, which is always .defaultRandom(): only @defaultRandom applies to it.`
      );
    }

    if (
      (databaseDefaults.length > 0 || columnDefault?.onCreate) &&
      !field.hasDirective(InternalDirective.HAS_DEFAULT)
    ) {
      field.addDirective(DirectiveNode.create(InternalDirective.HAS_DEFAULT));
    }
  }

  /**
   * A field a table directive can name: a column of the table, so not a relation, not `@clientOnly`, and not a `jsonb`
   * column (lists and other objects), which DSQL cannot index.
   */
  private _checkColumn(model: ObjectNode, name: string, directive: string) {
    const where = `@${directive} on ${model.name}`;
    const field = model.getField(name);

    if (!field || isInternal(field)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} names "${name}", which is not a field of ${model.name}.`
      );
    }

    if (isRelationField(field) || isClientOnly(field)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} names ${name}, which is not stored as a column. Name its key field instead.`
      );
    }

    const typeName = field.type.getTypeName();
    const typeDef = this.context.document.getNode(typeName);
    const isValue =
      isBuildInScalar(typeName) || (typeDef && (isScalarNode(typeDef) || isEnumNode(typeDef)));

    if (isListTypeNode(field.type) || !isValue) {
      throw new TransformerPluginExecutionError(
        this.name,
        `${where} names ${name}, a jsonb column, which DSQL cannot index.`
      );
    }
  }

  private _checkModel(model: ObjectNode) {
    for (const index of getIndexes(model)) {
      const owner = this._indexNames.get(index.name);

      if (owner) {
        throw new TransformerPluginExecutionError(
          this.name,
          `Index name "${index.name}" is used on both ${owner} and ${model.name}. Index names are unique per schema.`
        );
      }

      this._indexNames.set(index.name, model.name);

      if (!index.columns.length) {
        throw new TransformerPluginExecutionError(
          this.name,
          `@index "${index.name}" on ${model.name} has no columns.`
        );
      }

      for (const name of [
        ...index.columns.map((column) => column.field),
        ...(index.include ?? []),
      ]) {
        this._checkColumn(model, name, DsqlBaseDirective.INDEX);
      }
    }

    for (const fields of getUniqueConstraints(model)) {
      if (!fields.length) {
        throw new TransformerPluginExecutionError(
          this.name,
          `@unique on the type ${model.name} needs fields. Put @unique on the field for a single column.`
        );
      }

      for (const name of fields) {
        this._checkColumn(model, name, DsqlBaseDirective.UNIQUE);
      }
    }

    for (const field of model.fields ?? []) {
      const directive = field.getDirective(DsqlBaseDirective.UNIQUE);

      if (!directive) {
        continue;
      }

      if (directive.getArgument("fields")) {
        throw new TransformerPluginExecutionError(
          this.name,
          `@unique on ${model.name}.${field.name} takes no fields. Put @unique(fields: [...]) on the type for a composite constraint.`
        );
      }

      this._checkColumn(model, field.name, DsqlBaseDirective.UNIQUE);
    }
  }

  private _hasTableDirectives(node: ObjectNode) {
    return (
      node.hasDirective(DsqlBaseDirective.INDEX) ||
      node.hasDirective(DsqlBaseDirective.UNIQUE) ||
      (node.fields ?? []).some((field) => field.hasDirective(DsqlBaseDirective.UNIQUE))
    );
  }

  public before() {
    this._indexNames.clear();
  }

  public match(definition: DefinitionNode): boolean {
    // An interface's defaults reach the models that inherit the field; the interface is only cleaned.
    if (isInterfaceNode(definition)) {
      return this._hasDefaults(definition);
    }

    return (
      isObjectNode(definition) &&
      (this._hasTableDirectives(definition) || this._hasDefaults(definition))
    );
  }

  /**
   * Checks the defaults and marks the fields filled on create, before `ModelPlugin` builds the create inputs. A field an
   * interface adds to its implementors is already there.
   */
  public normalize(definition: ObjectNode | InterfaceNode) {
    if (!isObjectNode(definition)) {
      return;
    }

    for (const field of definition.fields ?? []) {
      this._checkDefaults(definition, field);
    }
  }

  /**
   * Checks the table directives once relation keys (added in normalize) and tenancy claims (added before it) exist.
   */
  public execute(definition: ObjectNode | InterfaceNode) {
    if (!isObjectNode(definition) || !this._hasTableDirectives(definition)) {
      return;
    }

    if (!isDsqlBaseTable(definition, this.context.options)) {
      throw new TransformerPluginExecutionError(
        this.name,
        `@index and @unique apply to dsqlbase tables: a @model that is not @clientOnly, in a "${DSQLBASE_DATA_SOURCE_TYPE}" data source. ${definition.name} is not one.`
      );
    }

    this._checkModel(definition);
  }

  public cleanup(definition: ObjectNode | InterfaceNode) {
    if (isObjectNode(definition)) {
      definition.removeDirective(DsqlBaseDirective.INDEX).removeDirective(DsqlBaseDirective.UNIQUE);
    }

    for (const field of definition.fields ?? []) {
      field
        .removeDirective(DsqlBaseDirective.UNIQUE)
        .removeDirective(DsqlBaseDirective.DEFAULT)
        .removeDirective(DsqlBaseDirective.DEFAULT_NOW)
        .removeDirective(DsqlBaseDirective.DEFAULT_RANDOM);
    }
  }

  public after() {
    this.context.document
      .removeNode(DsqlBaseDirective.INDEX)
      .removeNode(DsqlBaseDirective.UNIQUE)
      .removeNode(DsqlBaseDirective.DEFAULT)
      .removeNode(DsqlBaseDirective.DEFAULT_NOW)
      .removeNode(DsqlBaseDirective.DEFAULT_RANDOM)
      .removeNode(DSQL_INDEX_COLUMN)
      .removeNode(DSQL_NULLS_ORDER);
  }
}

export const dsqlBaseUtilsPlugin = createPluginFactory(DsqlBaseUtilsPlugin);
