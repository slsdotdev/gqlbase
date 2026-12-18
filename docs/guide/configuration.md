# Configuration

_Audience: people configuring the gqlbase CLI for a project._

## Config file

The CLI looks in the current working directory for, in order:

1. `gqlbase.config.js`
2. `gqlbase.config.mjs`
3. `gqlbase.config.cjs`

TypeScript config files (`gqlbase.config.ts`) are **not** supported; the entry is commented out in `packages/cli/src/config/resolveConfig.ts`. The file is loaded with a dynamic `import()` and must have a default export. If no file is found the CLI exits with an error; there is no config-less mode.

```js
// gqlbase.config.js
import { defineConfig } from "gqlbase/config";
import { zodSchemaGeneratorPlugin } from "gqlbase/plugins/zod";
import { dsqlbase } from "gqlbase/plugins/dsql";

export default defineConfig({
  source: "src/schema",
  output: "generated",
  transform: {
    relay: true,
    semanticNullability: true,
  },
  plugins: [zodSchemaGeneratorPlugin(), dsqlbase()],
});
```

`defineConfig` is an identity function that only provides typing (`packages/cli/src/config/defineConfig.ts`).

## Options

Defined in `packages/cli/src/config/config.ts`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `source` | `string \| string[]` | `"**/*.graphql"` | Files, globs or directories. A directory is expanded to every `.graphql`, `.gql` and `.graphqls` file below it. `node_modules`, `dist`, `build`, `.git` and the `output` directory are always ignored, so generated `.graphql` files are never read back. |
| `output` | `string` | `"generated"` | Output directory. Each plugin chooses its file path relative to it. |
| `plugins` | `(IPluginFactory \| IPluginFactory[])[]` | `[]` | Plugin factories and presets (arrays of factories), in execution order. |
| `transform` | `object` | `{}` | Transformer options, below. |
| `verbose` | `boolean` | `false` | Debug logging. |
| `watch` | `boolean` | `false` | Re-run when a GraphQL file under `source` is added, changed or removed (the output directory is ignored). |

### Transformer options

`transform` holds the options that shape the generated schema. The CLI passes them to the transformer, which fills in defaults and freezes them onto `context.options`; every plugin reads them there. They are defined in `packages/core/src/context/TransformerOptions.ts`.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `relay` | `boolean` | `false` | Relay output: the `Node` interface on models and Relay connections for list relations. Registers `NodeInterfacePlugin` and `ConnectionPlugin`. See [Relay](./relay.md). |
| `semanticNullability` | `boolean \| "force"` | `false` | Declares `@semanticNonNull`. When off, a schema that uses the directive fails validation. `"force"` also prints every non-null output field except `id` as nullable with `@semanticNonNull`. See [Models](./models.md#nullability-and-semanticnonnull). |
| `discriminatorSuffix` | `string` | `"type"` | The suffix of the discriminator a `@belongsTo` to a union or an interface adds when it names none: `owner` gives `ownerType`, or `ownerKind` with `"kind"`. See [Relations](./relations.md#union-and-interface-targets). |
| `operations` | `OperationType[]` | `["read", "write"]` | Operations generated for every `@model` that does not list its own. See [Models](./models.md#operations). |
| `tenancy` | `Record<string, { default?, claims }>` | `{}` | Tenancy scopes and their claims. Registers `TenancyPlugin` and declares `@scope` when it declares a scope. See [Tenancy](./tenancy.md). |
| `dataSources` | `Record<string, { type, default? }>` | `{}` | Data sources and the store type of each. Registers `DataSourcesPlugin` and declares `@dataSource` when it declares a source. See [Data sources](./data-sources.md). |

All matching files are read and joined into one document, separated by a newline, before parsing (`packages/shared/src/files/definitionFromFiles.ts`), so types can be split across files and extended with `extend`.

**Extensions.** An `extend` applies to a type declared in the source, in any file. `extend type Query`, `Mutation` or `Subscription` with no declaration creates that root type, and plugins add their operations to it. Any other extension of an undeclared type throws, as does an extension whose kind does not match the declaration (`extend input User` for `type User`). Types gqlbase declares or generates cannot be extended: declare them yourself instead (see [Models → Referencing generated types](./models.md#referencing-generated-types)).

## CLI

```
gqlbase [source] [options]
```

| Flag | Overrides |
| --- | --- |
| `[source]` (positional) | `source` |
| `-c, --config <file>` | path to the config file (instead of the default search) |
| `-o, --output <dir>` | `output` |
| `-v, --verbose` | `verbose` |
| `-w, --watch` | `watch` |

Resolution order is defaults → config file → CLI flags (`packages/cli/src/config/resolveConfig.ts`). A single run exits with code 1 when the transform fails. In watch mode, runs are debounced by 100 ms, and a failed run is logged without stopping the watcher.

## Plugins, presets and order

A plugin factory is a function returning `{ create(context) }`; presets are plain functions returning an array of factories. Nested arrays are flattened one level, so presets and single plugins can be mixed freely.

**Core plugins.** The transformer always registers these first, in this order (`packages/core/src/plugins/corePlugins.ts`): `InternalUtilsPlugin` (which provides `@gqlbase_internal` and `@gqlbase_typehint`), `UtilitiesPlugin`, `InterfaceUtilsPlugin`, `ScalarsPlugin`, then `RfcFeaturesPlugin` when `semanticNullability` is on, then `ModelPlugin`, then `TenancyPlugin` when `tenancy` declares a scope, then `DataSourcesPlugin` when `dataSources` declares a source, then `FilterPlugin`, `RelationsPlugin`, then `NodeInterfacePlugin` and `ConnectionPlugin` when `relay` is on, then `SchemaGeneratorPlugin`, `ModelTypesGeneratorPlugin`. They cannot be removed or reordered, and are configured only through the [transformer options](#transformer-options).

**Order matters.** Your plugins are registered after the core plugins, in the order listed. Within every phase, plugins run in registration order. Plugin names must be unique, so the same plugin cannot be registered twice.

| Preset / factory | Import | Plugins |
| --- | --- | --- |
| `appsyncPreset({ … })` | `gqlbase/plugins` | `AppSyncUtilsPlugin`, `AppSyncSchemaGeneratorPlugin`, `MiddyAppSyncGraphQLPlugin` (unless `middyAppSync.enable` is false), `AppSyncDynamoDBFilterPlugin` (with `dynamoDBFilter: true`) |
| `zodSchemaGeneratorPlugin({ … })` | `gqlbase/plugins/zod` | `ZodSchemaGeneratorPlugin` |
| `dsqlbase({ … })` | `gqlbase/plugins/dsql` | `DsqlBaseUtilsPlugin`, `DsqlBaseSchemaGeneratorPlugin` |

The core plugins and their helpers (`isModel`, `isRelationField`, `isSemanticNullable`, …) are exported from `@gqlbase/core/plugins` for plugin authors.

## Output files

| File (relative to `output`) | Written by |
| --- | --- |
| `schema.graphql` | `SchemaGeneratorPlugin` |
| `schema.types.ts` | `ModelTypesGeneratorPlugin`: support types that match `schema.graphql` (see [Schema types](#schema-types)). Capability plugins build on them. |
| `appsync/schema.graphql` | `AppSyncSchemaGeneratorPlugin` |
| `appsync/middy-appsync.types.ts` | `MiddyAppSyncGraphQLPlugin` |
| `yoga/resolvers.ts`, `yoga/scalars.ts` | `GraphQLYogaPlugin` |
| `zod/schema.validators.ts` | `ZodSchemaGeneratorPlugin` (`fileName` option) |
| `dsqlbase/schema.ts` | `DsqlBaseSchemaGeneratorPlugin` |

Existing files are overwritten; files a plugin no longer produces are not deleted.

## Programmatic use

```js
import { createTransformer } from "gqlbase";

const transformer = createTransformer({ semanticNullability: true });
const output = transformer.transform(sdlString);

output.schema; // printed schema.graphql
output.files; // [{ type, path, filename, content }]
```

### Schema types

`schema.types.ts` holds support types for every generator and for server code to build on. It describes the declared schema, not only the client one:

- **Fields:** every field but gqlbase's internal ones (`isSchemaTypeField`). `@serverOnly` and `@writeOnly` fields, relation keys and tenancy claims are in it, though `schema.graphql` leaves them out.
- **Definitions:** every definition the source declares, and everything reachable from those or from the operations (`collectSchemaTypeDefinitions`). A `@serverOnly` type, an enum only a hidden field uses and a declared enum nothing uses are in it. A definition a plugin adds that nothing uses, such as the filter input of an unused scalar, is not.

```ts
export type Scalars = {
  ID: { input: string; output: string };
  AWSJSON: { input: string; output: Record<string, unknown> };
};
export type Post$OwnFields = { id: Scalars["ID"]["output"]; title: Scalars["String"]["output"]; price: Money$Full; authorId?: Maybe<Scalars["ID"]["output"]> };
export type Post$Relations = { author?: Maybe<Author$Full> };
export type Post$Full = Post$OwnFields & Post$Relations;
export type FeedItem = Author$Full | Post$Full;
```

- **Every object and interface has three parts:**
  - `<Type>$OwnFields`: its fields, without relations;
  - `<Type>$Relations`: its relations, all optional, since each has its own resolver;
  - `<Type>$Full`: both.

  Types without relations get the same three parts (an empty `<Type>$Relations`). There is no type under the bare name. Fields reference the `$Full` part of other types.
- **`Scalars`** maps every built-in scalar and every scalar the schema types use to its `input` and `output` type, from its [type hint](./scalars.md#type-hints). Fields read `output` and input fields read `input`.
- Unions, inputs and enums keep their name. A union is a union of its members' `$Full` parts.
- **There is no `__typename`.** It is a resolver concern (see [AppSync types](./appsync.md#appsync-types)).
- The parts are named `<Type>$<Part>`. GraphQL names cannot hold `$`, so no schema type clashes with a part: `type PostFull` is allowed next to `Post$Full`. A schema type named `Scalars` or `Maybe` throws.

The stored outputs reference `<Type>$OwnFields`: an object column in dsqlbase holds the stored shape, hidden fields included, without relations. The AppSync resolver types omit the hidden fields from it (see [AppSync types](./appsync.md#appsync-types)).

`createTransformer` takes the [transformer options](#transformer-options) at the top level, next to `plugins`, with the same defaults. `transform()` returns `{ schema, files }` merged with whatever each plugin's `output()` returns (`schemaTypes` holds the content of `schema.types.ts`). Nothing is written to disk; the CLI does that.

## Migrating generated part names

The per-type parts of the generated types are renamed from `<Type><Part>` to `<Type>$<Part>`, so a schema type can no longer clash with them (`enum ProductSource` beside a `Product` model used to throw):

| Before | After |
| --- | --- |
| `PostOwnFields` | `Post$OwnFields` |
| `PostRelations` | `Post$Relations` |
| `PostFull` | `Post$Full` |
| `PostSource` (AppSync resolver types) | `Post$Source` |

Rename the imports in your code; a find-and-replace on each suffix is enough. Schema types that were renamed to avoid a clash can take their names back.

## Migrating to dsqlbase 0.3

The dsqlbase plugins generate a schema for dsqlbase `0.3`. Upgrade `dsqlbase` (and `@dsqlbase/core`, `@dsqlbase/migration`) with gqlbase.

**Schema.**

- `@embedded` is removed, since dsqlbase no longer has `embedded()`. Drop it: the type becomes a `jsonb` document (`record()`), like any other object field. DSQL cannot change a column's type in place, so an existing table needs a new column, a backfill (`jsonb_build_object(...)` over the old columns), then a switch.
- `@sortable` is removed, and an object field no longer orders by its members (`orderBy: { price: { amount: desc } }`).
- `<Type>FieldFilterInput` has `exists` only: the `where` on an object field's members is gone, and `<Type>FilterInput` is no longer generated for types that are not filtered as a model.

**Database (dsqlbase).**

- Tenancy scopes are dsqlbase row policies, not `tenantScope`. Every scoped table is a plain `table()`, its claim columns are `.readOnly().$onCreate(() => sql.claim(...))`, and it has a restrictive `<scope>_isolation` and a permissive `<scope>_access` policy ([Tenancy](./tenancy.md#database)). The tables and columns are unchanged, so no migration runs.
- Client code: `$identityClaims(...)` → `$withClaims(...)`, `createClient({ tenancy: { enforce: false } })` → `createClient({ policies: { bypass: true } })`. A caller without a claim sees no rows instead of a `TenancyError`.
- Relation keys are `guid("<col>")`; dsqlbase names their ids through the relations. A claim is a `guid()` only in a table where it keys a node, so it reads back as a raw uuid elsewhere.
- Every interface and union whose members are all tables is a `union("<alias>", { members, columns })` with the [columns its members share](./dsqlbase.md#polymorphic-relations), whether a relation targets it or not.
- Rows carry `__meta` and `__type` (were `$$meta` and `$$key`): `{ ...row, __typename: row.__meta.__typename }`.
- dsqlbase's own client changes (`get`, `update` and `delete` by `key`, `paginatedQuery`, `$findByGlobalId(id)`) are in its changelog.

## Migrating from 0.1

0.2.0 moves the base and Relay plugins into core, adds transformer options, and changes some output paths ([decision 0003](../decisions/0003-core-plugins-and-transformer-options.md)).

**Config.**

```diff
  import { defineConfig } from "gqlbase/config";
- import { basePreset, relayPreset, appsyncPreset } from "gqlbase/plugins";
+ import { appsyncPreset } from "gqlbase/plugins";

  export default defineConfig({
    source: "src/schema",
    output: "generated",
+   transform: {
+     relay: true,               // was relayPreset()
+     semanticNullability: true, // needed if the schema uses @semanticNonNull
+     operations: ["read"],      // was basePreset({ operations })
+   },
-   plugins: [basePreset({ operations: ["read"] }), relayPreset(), appsyncPreset()],
+   plugins: [appsyncPreset()],
  });
```

- `basePreset()`, `relayPreset()` and the `plugins/base` and `plugins/relay` subpaths are removed. The base plugins and their helpers (`isModel`, `isRelationField`, `isSemanticNullable`, …) are exported from `@gqlbase/core/plugins`.
- `@semanticNonNull` is declared only with `semanticNullability: true`. Without it, a schema that uses the directive fails validation.

**Dependencies.**

- Install `graphql@16` (the peer range is `^16.8.1`). TypeScript is now a dependency of gqlbase, so it no longer has to be in your project.
- The generated dsqlbase schema needs `dsqlbase@^0.2` (`tenantScope`, `guid`, `array`, `record`, `embedded`, `union` columns; `@index` has no `sort`). See [Install](./install.md#what-the-generated-code-needs-at-runtime).
- The Drizzle generator (`@gqlbase/plugins/drizzle`, `gqlbase/plugins/drizzle`) is removed. dsqlbase is the database target; a project that needs Drizzle can stay on 0.1 for that output.

**Imports of generated files.**

| 0.1 | 0.2 |
| --- | --- |
| `generated/models.typegen` | `generated/schema.types` |
| `generated/dsqlbase.schema` | `generated/dsqlbase/schema` |
| `generated/appsync/middy-appsync.typegen` | `generated/appsync/middy-appsync.types` |

**Output changes to check.**

- `schema.types.ts` matched `schema.graphql` in 0.2: no `@serverOnly` or `@writeOnly` fields, relation keys or unused definitions. This changed again in the next minor ([decision 0013](../decisions/0013-schema-types-declared-shape.md)): the schema types now keep them (see [Schema types](#schema-types)). Resolver code that reads those from a parent uses the AppSync `<Type>Source` type, which its `source` has.
- `appsyncPreset({ middyAppSync: { relationsOnly } })` is replaced by `resolvers`: `relationsOnly: true` → `resolvers: "declared"` (the default), `relationsOnly: false` → `resolvers: "all"`. `"declared"` also types [`@computed`](./appsync.md#computed-fields) fields.
- `appsync/middy-appsync.types.ts` declares an [AppSync version](./appsync.md#appsync-types) of each object, interface and union under its schema name, and re-exports only enums, inputs and `Scalars`. Import resolver types from it rather than from `schema.types`.
- `schema.types.ts` splits each object and interface into `<Type>OwnFields`, `<Type>Relations` and `<Type>Full`, and the bare name is gone: `Post` → `PostFull` (or `PostOwnFields` for a stored shape). Scalars are typed through `Scalars["<Name>"]["input" | "output"]`. `__typename` and `RequiredTypename` are gone. See [Schema types](#schema-types).
- Unused enums, inputs, unions and scalars are no longer printed in `schema.graphql` or the AppSync schema.
- Without Relay, `@hasMany` fields and list queries return `[T!]` (was `[T]`), or `[T!]!` for a non-null field. `relationPlugin({ usePaginationTypes })` and its `{ items, nextToken }` shape are removed.

**Database (dsqlbase).**

- List fields are `array()` and other object fields are `record()` columns, both `jsonb` (was `json`). DSQL cannot change a column's type in place: add the new column, backfill it, then switch.
- `$enum` is emitted only for enums a column uses, so an import of another enum from `dsqlbase/schema` fails; import it from `schema.types`.

**Relations to unions and interfaces** ([Relations](./relations.md#union-and-interface-targets)).

- `@belongsTo` adds a `<field>Type: String` discriminator (`@serverOnly @writeOnly`) beside the key; rename it with `discriminator:`, or change the suffix with `discriminatorSuffix`.
- `@hasOne` and `@hasMany` keys on the members are nullable, as the relation is (they were non-null). On an interface they go on each implementing type, not on the interface.
- Members that mix `GUID` ids with other id types throw.

**Schemas that now fail the transform.** Each of these used to pass silently and lose something:

- a scalar named `SafeInt` or `GUID` (now built in), or `Long` with `appsyncPreset` (declared by it): remove your declaration;
- `extend` of a type that is not declared (other than `Query`, `Mutation` and `Subscription`), or an extension whose kind does not match the declaration;
- a declared `key:` on a relation that gets no key field, when that field does not exist;
- `@gqlbase_typehint(type: "string")`: the value is an enum literal, `type: string`.

**Client operations: filters and ordering** ([decision 0004](../decisions/0004-filters-ordering-and-relation-keys.md)).

- Filter operators are renamed: `ne` → `neq`, `le` → `lte`, `ge` → `gte`; `notContains` becomes `not: { <field>: { contains } }`; `size` is removed. The full table is in [Models → Migrating from the 0.1 operators](./models.md#migrating-from-the-01-operators).
- `SortDirection` is `asc`/`desc` (was `ASC`/`DESC`, unused) and every `@hasMany` takes `orderBy`.
- `Date`, `DateTime` and `Time` filters lose `beginsWith`, `endsWith` and `contains`; scope by range instead (`{ between: ["2026-09-01", "2026-09-30"] }`).
- `@writeOnly` fields are no longer in `<Model>FilterInput`. Add `@filterOnly` to keep one.
- Relation keys are added only between stored types: a `@hasMany` on a plain type no longer adds a key to its target.
- With Relay and without `semanticNullability`, `edges` is `[XEdge!]!` and `XEdge.node` is non-null.

**Zod schemas** ([Zod](./zod.md)). In 0.2 the schemas followed the public schema; the object schemas have since gone back to the stored row (see the last bullet).

- `Create<Model>InputSchema` and `Update<Model>InputSchema` have exactly the fields of `Create<Model>Input` and `Update<Model>Input`: no `@readOnly` or `@serverOnly` fields and no relation keys. Validate the client input, then add the values the server sets:

  ```diff
  - const data = validate(CreateCategoryInputSchema, { ...args.input, createdAt: now });
  - await dsql.categories.create({ data });
  + const input = validate(CreateCategoryInputSchema, args.input);
  + await dsql.categories.create({ data: { ...input, createdAt: now } });
  ```

- A model gets a create or update schema only if it has that input, so `@model(operations: [...])` without `create` or `update` means no schema for it. Nested objects reference `<Type>InputSchema` instead of `<Type>Schema`.
- In 0.2, `<Type>Schema` had no `@serverOnly` fields and `@serverOnly` types got no schema. It now has every non-internal field, and every definition in the schema types gets one (see [Zod](./zod.md#object-schemas-typeschema)).

**Plugin authors.**

- `ModelTypesGeneratorPluginOptions` (`fileName`) is removed: the schema types are always `schema.types.ts`, and `transform()` returns them as `schemaTypes`.
- `shouldIncludeInZodCreate`, `shouldIncludeInZodUpdate` and `isPaginationConnection` are removed. Filter inputs moved from `ModelPlugin` to the core `FilterPlugin`.
- `@constraint` is removed from input fields and arguments as well as object fields.
- Duplicate definitions throw `InvalidDefinitionError` (was `Error`).

## Related

- [Install](./install.md)
- [Architecture](../internals/architecture.md) — the phases and how plugins are called
- [Plugin API](../internals/plugin-api.md) — writing your own plugin
- [Known gaps](../internals/known-gaps.md)
