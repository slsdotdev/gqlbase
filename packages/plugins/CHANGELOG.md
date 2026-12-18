# @gqlbase/plugins

## 0.5.0

### Minor Changes

- a79c715: **Breaking.** The dsqlbase plugins now generate a schema for dsqlbase 0.3. Upgrade `dsqlbase`, `@dsqlbase/core` and `@dsqlbase/migration` to `^0.3` along with this release.

  - **Tenancy is enforced with row policies.** Tenancy scopes and `@scope` are unchanged. Each table in a scope with claims is now a plain `table()` rather than `<scope>Scope.table()`. Its claim columns are `.readOnly().$onCreate(() => sql.claim("<claim>"))`. The table gets two policies: a restrictive `<scope>_isolation`, which matches every claim column against the request's claims, and a permissive `<scope>_access`. Derive clients with `$withClaims(...)` instead of `$identityClaims(...)`. Read across tenants with `createClient({ policies: { bypass: true } })` instead of `tenancy: { enforce: false }`. A caller missing a claim now sees no rows instead of getting an error. A claim field that declares `@default(onCreate:)` now throws. The tables and columns do not change, so no migration runs.
  - **Every interface and union whose members are all dsqlbase tables is now a `union()`**, except `Node`, even when no relation targets it. Its shape is `union("<alias>", { members, columns })`, where `columns` holds the fields every member stores the same way. A relation into it uses a shared column when there is one.
  - **Relation keys are `guid("<col>")`.** dsqlbase now names their ids through the relations. A tenancy claim is a `guid()` only in tables where it keys a node. In other tables it reads back as a raw uuid.
  - **`@embedded` is removed**, because dsqlbase no longer has `embedded()`. A field of that type is now one `jsonb` document (`record()`). An existing table needs a new column, a backfill and a switch.
  - **`@sortable` is removed**, and so is ordering by the members of an object field.
  - **`<Type>FieldFilterInput` now has `exists` only.** The nested `where` on an object field's members is gone, since no backend can run it.
  - Rows from dsqlbase carry `__meta` and `__type`, formerly `$$meta` and `$$key`. A `node` resolver now returns `{ ...row, __typename: row.__meta.__typename }`.

  Read more: [Configuration → Migrating to dsqlbase 0.3](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#migrating-to-dsqlbase-03), [Tenancy → Database](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/tenancy.md#database), [dsqlbase → Polymorphic relations](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/dsqlbase.md#polymorphic-relations), [Models → Object fields](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#object-fields).

- d9cb114: **Breaking.** Generated per-type helper types are now named `<Type>$<Part>`, so they can no longer clash with your schema's own types. Before, a schema that declared `enum ProductSource` next to a `Product` model, or `type PostFull`, failed to transform.

  - `schema.types.ts`: `PostOwnFields` → `Post$OwnFields`, `PostRelations` → `Post$Relations`, `PostFull` → `Post$Full`.
  - `appsync/middy-appsync.types.ts`: `PostSource` → `Post$Source`.

  Rename the imports in your code. A find-and-replace on each suffix is enough. `Maybe`, `Scalars` and the resolver utilities (`WithTypename`, `WithRequiredTypename`, `WithOptional`, `Override`) keep their names and still throw when your schema declares them.

  Plugin authors can now extend `ResolverTypesGeneratorBase` from `@gqlbase/core/plugins` to generate resolver types for another runtime. `isComputed` and `ResolverDirective` are exported from the same module.

  Read more: [Configuration → Migrating generated part names](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#migrating-generated-part-names), [Configuration → Schema types](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#schema-types), [AppSync → AppSync types](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/appsync.md#appsync-types).

- d9cb114: New `graphQLYogaPlugin` (`gqlbase/plugins/yoga`) generates resolver builders for serving the schema with graphql-yoga:

  - `yoga/resolvers.ts` has the same API types as the AppSync resolver types, under the schema's names, plus a `Definition` of every typed field. It exports the builders `object`, `query`, `mutation` and `subscription`, which have the names `@middy-appsync/graphql` uses and GraphQL's `(source, args, context, info)` handler signature. `defineResolvers(...)` merges the resolver maps with `mergeResolvers` from `@graphql-tools/merge`, for `createSchema`.
  - Declare your context type by augmenting the generated `Context` interface (`declare module "./generated/yoga/resolvers.js"`).
  - Unions and interfaces take an optional `__resolveType(value, context, info)`. Without one, the value's `__typename` decides. Unlike the AppSync types, their values do not require `__typename`, so a resolver can return a stored row as it is and let `__resolveType` identify it.
  - `yoga/scalars.ts` implements the schema's scalars with `graphql-scalars`. They validate input but pass resolvers the value the client sent: a `DateTime` stays a string, as the schema types, Zod and dsqlbase see it. Map custom scalars with `scalars: { Currency: "CurrencyResolver" }`.

  `@computed` now works with either resolver plugin, or both. Install `graphql-yoga`, `graphql-scalars` and `@graphql-tools/merge` in the project that uses the output.

  Read more: [GraphQL Yoga](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/yoga.md), [Scalars](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/scalars.md), [Install](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/install.md).

### Patch Changes

- Updated dependencies [a79c715]
- Updated dependencies [bc22ab2]
- Updated dependencies [d9cb114]
- Updated dependencies [d9cb114]
  - @gqlbase/core@0.5.0
  - @gqlbase/shared@0.5.0

## 0.4.0

### Minor Changes

- 47768c9: **Breaking:** `schema.types.ts` and the Zod object schemas describe the declared schema, not only the client one. `<Type>OwnFields`, `<Type>Full` and `<Type>Schema` now include `@serverOnly` and `@writeOnly` fields, relation keys and tenancy claims. `@serverOnly` types, enums that only hidden fields use, and declared definitions nothing uses are typed too, and get a Zod schema. Definitions a plugin adds that nothing uses (filters of unused scalars, unused built-in scalars) stay out. Server code no longer has to re-type hidden fields (`Integration & { vendorId: string }` becomes `IntegrationOwnFields`).

  What to check:
  - Code that builds an `OwnFields`/`Full` value from a public payload must now supply the required hidden fields, or use the AppSync type instead.
  - `<Type>Schema` validates a stored row: it requires non-null hidden fields such as claims and keys. Validate client input with `Create`/`Update<Model>InputSchema`, which are unchanged.
  - `dsqlbase/schema.ts` imports the column type of a `@serverOnly` object as `<Type>OwnFields` from the schema types instead of declaring `<Type>` itself.

  The output schema, the AppSync schema, the GraphQL inputs and filters, and the dsqlbase tables are unchanged. The AppSync resolver types keep their public surface: `<Type>` omits the hidden fields (`Omit<<Type>OwnFields, …>`). **Breaking:** `<Type>Source` is `<Type> & Partial<Pick<<Type>OwnFields, …>>`, so its hidden fields are optional even when non-null (claims, required relation keys). The parent's result type leaves them out, so nothing guaranteed them. Child resolvers that read them from `source` must check they are there.

  For plugin authors: use `isSchemaTypeField` and `collectSchemaTypeDefinitions` for outputs that server code reads, and `isPublicSchemaField`/`collectPublicDefinitions` for the client schema. The context has `sourceDefinitions`, the names the source declares. `TypesGeneratorBase._referenceType(name, refs)` only imports now, and `TypeReferences` has no `declarations`.

  Read more: [Field visibility](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/field-visibility.md), [Configuration → Schema types](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#schema-types), [AppSync](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/appsync.md#appsync-types), [Zod](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/zod.md).

### Patch Changes

- Updated dependencies [47768c9]
  - @gqlbase/core@0.4.0
  - @gqlbase/shared@0.4.0

## 0.3.0

### Minor Changes

- ef79c7b: **Breaking:** the output schema prints `GUID` as `ID`. Model ids, `node(id:)`, `get<Model>(id:)`, relation keys, inputs and filters all become `ID`, as Relay requires for `Node.id`. `GUID` fields now filter with the shared `IDFilterInput`, and `GUIDFilterInput` is gone. The generated TS types, Zod schemas and dsqlbase columns are unchanged.

  **Breaking:** only a `@belongsTo` decides whether a relation key is required. A `@hasOne`/`@hasMany` now adds a nullable key whatever its own nullability, and leaves a key that a `@belongsTo` on the target stores to that relation. Before, the relation normalized first decided, so a non-null `[Resource!]! @hasMany` could make the key of a nullable `@belongsTo` non-null (`ownerId: guid("owner_id").notNull()`). Keys added only by a non-null `@hasOne`/`@hasMany` lose `.notNull()`. A key that a non-null `@belongsTo` stores may gain it. Declare the key to require it without a `@belongsTo`. A `@hasOne`/`@hasMany` whose key a `@belongsTo` on the target stores must now be pointed at by that `@belongsTo` (the source itself, or a union or an interface including it), or the transform throws. Review your migrations.

  For plugin authors: `parseFieldRelation` takes the transformer options as a fourth argument (`this.context.options`).

  New transformer options:
  - `discriminatorSuffix` names the discriminator of a `@belongsTo` to a union or an interface. For example, `"kind"` gives `ownerKind`. The default stays `"type"`.
  - `semanticNullability: "force"` prints every non-null output field except `id` as nullable with `@semanticNonNull`, level by level (`[String!]!` becomes `[String] @semanticNonNull(levels: [0, 1])`). Inputs and generated code are unchanged. The AppSync schema, which drops the directive, prints those fields as plain nullable.

  Read more: [Relations](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/relations.md), [Models](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#nullability-and-semanticnonnull), [Scalars](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/scalars.md#guid), [Relay](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/relay.md), [Configuration](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#transformer-options).

### Patch Changes

- Updated dependencies [ef79c7b]
  - @gqlbase/core@0.3.0
  - @gqlbase/shared@0.3.0

## 0.2.1

### Patch Changes

- afeb9ec: Zod: a hand-written mutation input that retypes a field, such as a relation written through a nested create input (`schedule: CreateEmployeeScheduleInput!`), now references that input's schema instead of the related model's output schema. The input schemas a generated schema references are emitted without `generateArgumentSchemas`. A `@oneOf` input becomes a union of single-field strict objects.

  Read more: [Zod](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/zod.md).
  - @gqlbase/core@0.2.1
  - @gqlbase/shared@0.2.1

## 0.2.0

### Minor Changes

- a28b646: **Breaking:** 0.2.0 restructures the configuration and the generated output. Follow the [migration guide](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#migrating-from-01).

  - **Core plugins.** Models, relations, filters, field visibility, scalars and the SDL and TypeScript outputs are core plugins that every transformer registers. `basePreset()`, `relayPreset()` and their `plugins/base` and `plugins/relay` subpaths are removed. The plugins and their helpers are exported from `@gqlbase/core/plugins`, and `createTransformer` no longer requires `plugins`.
  - **Transformer options** are set under `transform` in the config: `relay` (was `relayPreset()`), `semanticNullability` (required for `@semanticNonNull`), `operations` (was `basePreset({ operations })`), `tenancy` and `dataSources`.
  - **Lists.** Without Relay, `@hasMany` fields and list queries return `[T!]` and keep the field's nullability. The `{ items, nextToken }` shape is removed. With Relay and without `semanticNullability`, `edges` is `[XEdge!]!` and `XEdge.node` is non-null.
  - **Generated files.** `schema.types.ts` (was `models.typegen.ts`), `dsqlbase/schema.ts` (was `dsqlbase.schema.ts`), `appsync/middy-appsync.types.ts` (was `appsync/middy-appsync.typegen.ts`).
  - **Schema types.** Each object and interface is split into `<Type>OwnFields`, `<Type>Relations` and `<Type>Full`; the bare name is gone. Scalars are typed through a `Scalars` map with `input` and `output` sides.
  - **Public schema.** `schema.graphql`, the AppSync schema and the schema types contain only what clients can reach: no `@serverOnly` or `@writeOnly` fields, no relation keys, no unused definitions.
  - **Type visibility.** `@serverOnly` and `@clientOnly` can mark an object type: a `@serverOnly` type is stored but never public, a `@clientOnly` type is public but never stored.
  - **Schemas that now fail.** `extend` of an undeclared type no longer disappears silently: `extend type Query`, `Mutation` or `Subscription` creates the root type, and any other extension of an undeclared type, or of the wrong kind, throws.
  - **Drizzle removed.** The Drizzle generator and `@gqlbase/plugins/drizzle` are removed; dsqlbase is the database target.
  - **Dependencies.** `graphql` (`^16.8.1`) is the only peer dependency. TypeScript 6 is a dependency, so a project can use any TypeScript version. Node.js 22 or later.

  Read more: [Install](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/install.md), [Configuration](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md), [Field visibility](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/field-visibility.md#on-an-object-type).

- a28b646: AppSync resolver types and DynamoDB filters.

  - `appsync/middy-appsync.types.ts` declares an AppSync version of each public object, interface and union under its schema name. Relations are optional, so a resolver can return preloaded data. A resolver's `source` is `<Type>Source`, which adds the hidden stored fields (relation keys, `@serverOnly`, `@writeOnly`). Only enums, inputs and `Scalars` are re-exported.
  - **Breaking:** `middyAppSync.relationsOnly` is replaced by `resolvers: "declared" | "all"` (`true` → `"declared"`, the default; `false` → `"all"`).
  - `@computed` marks a field that has its own resolver: it gets an entry and is optional in its type.
  - `appsyncPreset({ dynamoDBFilter: true })` emits `appsync/dynamodb-filter.ts`, whose `toDynamoDBFilter(filter)` turns a generated filter input into a DynamoDB filter for APPSYNC_JS resolvers.

  Read more: [AppSync](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/appsync.md).

- e656207: Data sources.

  - `transform.dataSources` declares named stores (`{ db: { type: "dsqlbase", default: true }, integrations: { type: "service" } }`), and `@dataSource(name:)` puts a stored model in one. A model without it is in the default source.
  - Operations, relation keys, tenancy and the public schema are the same in every source. Generators read the source with `getDataSource` and `isInDataSourceType`.
  - dsqlbase emits tables only for the source with `type: "dsqlbase"`, and throws when more than one source has that type. A relation to a model in another source keeps its key column but gets no relation; a key to a `GUID` model there is `text()`.
  - Without `dataSources`, nothing changes.

  Read more: [Data sources](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/data-sources.md).

- a28b646: **Breaking:** the generated dsqlbase schema requires `dsqlbase@^0.2`.

  - **Options.** `dsqlbase({ scalarMap, emitOutput })`, so a config file can map a custom scalar to a column (`{ Decimal: { type: "string", dataType: "numeric" } }`). `@gqlbase/plugins/dsql` exports the option types.
  - **Indexes.** `@index(name, columns, unique, include, distinctNulls)` on a type, `@unique(fields:)` on a type for a composite constraint, and `@unique` on a field. Every named field must be an indexable column (not a relation, `@clientOnly` or `jsonb` column), and index names must be unique.
  - **Global ids.** A model with `id: GUID!` has a `guid("id")` primary key, and keys that hold its ids are `guid()` columns. Every table carries `.meta({ __typename })`, so rows have `$$meta.__typename`.
  - **Polymorphic relations.** A relation to a union or interface of tables relates to an exported `union()`. A `@belongsTo` stores a `guid()` key and a `text` discriminator.
  - **Column defaults.** `@defaultNow`, `@defaultRandom` and `@default(value:, onCreate:, onUpdate:)`. A field with a database default or `onCreate` is optional in the create input and its Zod schema.
  - `$enum` is emitted only for enums a column uses.

  Read more: [dsqlbase](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/dsqlbase.md).

- a28b646: **Breaking:** dsqlbase stores list fields as `array()` and other object fields as `record()` columns, both `jsonb` (they were `json`), so list filters run. DSQL cannot change a column's type in place: add a column, backfill it, then switch. See [Upgrading existing tables](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/embedded-objects.md#upgrading-existing-tables).

  - `@embedded` on an object type stores its fields as a column group (`price_amount`, `price_currency`) through an `embedded({...})` shape. An embedded type cannot be a `@model`, have an `id` or relations, or contain itself through non-list members.
  - `@index` and `@unique` name an embedded member by path (`"price.amount"`), and `orderBy` reaches its members.

  Read more: [Embedded objects](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/embedded-objects.md).

- a28b646: **Breaking:** filters use one operator vocabulary on every backend: `eq neq lt lte gt gte in between beginsWith endsWith contains exists`, with `and`, `or` and `not`.

  - Renamed: `ne` → `neq`, `le` → `lte`, `ge` → `gte`. `notContains: x` becomes `not: { <field>: { contains: x } }`, and `size` is removed. `endsWith` is new.
  - `Date`, `DateTime`, `Time` and `Timestamp` filter as dates: ranges and `between`, no substring operators.
  - `between` is typed as a pair: `[T, T]` in TypeScript, `z.tuple` in Zod.
  - Lists of scalars and enums filter with `<Type>ListFilterInput { contains: [T!], exists }`.
  - Object and interface fields filter through `<Type>FieldFilterInput { exists, where }`, to any depth. Union fields get `exists`.
  - `@readOnly` fields are filterable. `@writeOnly` fields are not, unless they are also `@filterOnly`.
  - Every `@hasMany` field takes `filter`, whatever type declares it.
  - **Ordering.** Every `@hasMany` field and list query takes `orderBy: <Target>OrderByInput`, a `{ field: asc | desc }` map. `SortDirection` is `asc`/`desc`. `@sortable` lets a field of an object type order by the object's members.

  Read more: [Filter inputs](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#filter-inputs), [Operator sets](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#operator-sets), [Ordering](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#ordering).

- a28b646: Two new built-in scalars, and stricter type hints.

  - **`SafeInt`:** an integer within `Number.isSafeInteger`, typed `number`. Zod validates it with `z.number().int()`, AppSync maps it to `Long`, and dsqlbase stores it in a `bigint` column that reads back as a `number` (the generated file imports `@dsqlbase/core` for it).
  - **`GUID`:** a global id, a model's id that also names its model. Declare `id: GUID!` on a model, or `interface Node { id: GUID! }` with Relay. `get`, `delete` and `Query.node` take the model's id type.
  - **Breaking:** a schema that declares its own `SafeInt` or `GUID`, or `Long` with `appsyncPreset`, now conflicts with the built-in.
  - **Breaking:** `@gqlbase_typehint(type:)` takes an enum literal (`type: string`). A string literal or an unknown value fails the transform instead of becoming `unknown`. A scalar can also take an `input` hint for the argument side.
  - The AppSync schema maps a custom scalar by its type hint instead of throwing. Only a scalar with an `unknown` or missing hint needs `scalarMappings`.

  Read more: [Scalars](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/scalars.md).

- a28b646: Tenancy scopes.

  - `transform.tenancy` declares scopes and their claims: `{ workspace: { default: true, claims: { workspaceId: "ID" } }, global: { claims: null } }`. `@scope(name:)` puts a stored model in a scope; the default scope applies to every stored model without one. A name that is not a declared scope throws.
  - Each claim is added to the model as a non-null `@serverOnly` field, so a relation keyed on a claim reuses it. Declare the field on the model to expose it.
  - dsqlbase exports each scope with claims as `<scope>Scope = tenantScope({...})` and its models as `<scope>Scope.table(...)`. A client derived with `$identityClaims` fills and filters the claims.
  - Generators read a model's scope with `getScope(model, context.options)`. Without `tenancy`, nothing changes.

  Read more: [Tenancy](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/tenancy.md).

- a28b646: **Breaking:** the Zod schemas follow the public schema.

  - `Create<Model>InputSchema` and `Update<Model>InputSchema` have exactly the fields of the GraphQL inputs: no `@readOnly` or `@serverOnly` fields and no relation keys. Validate `args.input`, then add the values the server sets. A model gets a schema only for the inputs it has, and nested objects reference `<Type>InputSchema`.
  - `<Type>Schema` leaves out `@serverOnly` fields, and definitions clients cannot reach get no schema. A union lists only its public members.
  - `zodSchemaGeneratorPlugin({ scalars })` sets the Zod code for a named scalar: `{ Currency: 'z.string().regex(/^[A-Z]{3}$/)' }`.

  Read more: [Zod](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/zod.md).

### Patch Changes

- Updated dependencies [a28b646]
- Updated dependencies [e656207]
- Updated dependencies [a28b646]
- Updated dependencies [a28b646]
- Updated dependencies [a28b646]
- Updated dependencies [a28b646]
- Updated dependencies [a28b646]
- Updated dependencies [a28b646]
  - @gqlbase/core@0.2.0
  - @gqlbase/shared@0.2.0

## 0.1.11

### Patch Changes

- 66f689e: Plugin fixes
  - @gqlbase/core@0.1.11
  - @gqlbase/shared@0.1.11

## 0.1.10

### Patch Changes

- 09b33a7: Fix zod schemas dependency refs
  - @gqlbase/core@0.1.10
  - @gqlbase/shared@0.1.10

## 0.1.9

### Patch Changes

- 2fe3339: zod plugin: derive create/update schemas from `@model` types
  - `ZodSchemaGeneratorPlugin` now emits `Create${Model}InputSchema` and `Update${Model}InputSchema` directly from each `@model` object instead of the public GraphQL input. The schemas describe the full persistence row: `@serverOnly` and `@readOnly` fields are included; relations, `@clientOnly`, and the opposing `@createOnly`/`@updateOnly` fields are excluded. Non-null model fields on update are now `.optional()` (no `.nullable()`); nullable fields stay `.optional().nullable()`. `id` is required on update and optional on create.
  - Input definitions are no longer matched by default. New `generateArgumentSchemas` option (default `false`) walks every field argument across Query/Mutation/Subscription and object fields, emitting zod schemas for argument types and their transitive dependencies (filter inputs, custom inputs). Already-emitted names are not overwritten.
  - `ModelPlugin.execute()` now respects `@model(operations:)` when building inputs — `CreateXInput` / `UpdateXInput` / `XFilterInput` are only emitted for the corresponding enabled operations.
  - `basePreset()` accepts `{ operations }` and forwards it to `ModelPlugin`.
  - `MiddyAppSyncGraphQLPlugin` moved from `@gqlbase/plugins/middy` to `@gqlbase/plugins/appsync` and is now bundled inside `appsyncPreset()` via the new `middyAppSync` option.
  - @gqlbase/core@0.1.9
  - @gqlbase/shared@0.1.9

## 0.1.8

### Patch Changes

- 25c27f1: codegen fixes
  - @gqlbase/core@0.1.8
  - @gqlbase/shared@0.1.8

## 0.1.7

### Patch Changes

- ff979f8: Added DsqlBaseSchemaGeneratorPlugin
  - @gqlbase/core@0.1.7
  - @gqlbase/shared@0.1.7

## 0.1.6

### Patch Changes

- c677464: Fix relations key parsing
- 18da481: Update deps
- Updated dependencies [18da481]
  - @gqlbase/shared@0.1.6
  - @gqlbase/core@0.1.6

## 0.1.5

### Patch Changes

- c265909: Added DrizzleSchemaGenerator plugin
  - @gqlbase/core@0.1.5
  - @gqlbase/shared@0.1.5

## 0.1.4

### Patch Changes

- cd20bc5: Added ZodSchemaGeneratorPlugin
  - @gqlbase/core@0.1.4
  - @gqlbase/shared@0.1.4

## 0.1.3

### Patch Changes

- ef8127f: Bug fixes and improvements
- 5c99042: relations only typegen for MyddyAppSyncGraphQLPlugin option
  - @gqlbase/core@0.1.3
  - @gqlbase/shared@0.1.3

## 0.1.2

### Patch Changes

- feca490: Added `@belongsTo` on RelationsPlugin
- Updated dependencies [feca490]
  - @gqlbase/core@0.1.2
  - @gqlbase/shared@0.1.2

## 0.1.1

### Patch Changes

- 06cd90b: Base plugins fixes
  - fixes key generation for operation nodes
  - adds filters for `hasMany` relations on model fields
  - runs model transformation in two stages to avoid positioning issues

- 72052ff: Added MiddyAppSyncGraphQLPlugin
  - @gqlbase/core@0.1.1
  - @gqlbase/shared@0.1.1

## 0.1.0

### Minor Changes

- 24f07c8: Transformer outputs file contents rather than write to fs.

### Patch Changes

- Updated dependencies [24f07c8]
  - @gqlbase/shared@0.1.0
  - @gqlbase/core@0.1.0

## 0.0.10

### Patch Changes

- cbd7391: Update dependencies
- Updated dependencies [cbd7391]
  - @gqlbase/shared@0.0.10
  - @gqlbase/core@0.0.10

## 0.0.9

### Patch Changes

- Updated dependencies [ec95c9c]
  - @gqlbase/shared@0.0.9
  - @gqlbase/core@0.0.9

## 0.0.8

### Patch Changes

- 2f3cc44: Added `appSyncPreset` with `AppSynUtilsPlugin` for aws appsync support
- 2f3cc44: Added AppSyncSchemaGeneratorPlugin
  - @gqlbase/core@0.0.8
  - @gqlbase/shared@0.0.8

## 0.0.7

### Patch Changes

- 309082b: Add test coverage for `ConnectionPlugin` and detect conflicting pagination connection types from `RelationsPlugin`.
- 309082b: Add comprehensive test coverage for `NodeInterfacePlugin` and refactor plugin to use `TransformerPluginBase`.
- 309082b: Fix level-aware semantic nullability in type generation. `isSemanticNullable` now unwraps to the correct depth level, and `ModelTypesGeneratorPlugin` wraps inner list types with `Maybe` when they are nullable at their respective level.
- 309082b: Added InterfaceUtilsPlugin
- 309082b: Added RfcFeaturesPlugin
- Updated dependencies [309082b]
  - @gqlbase/core@0.0.7
  - @gqlbase/shared@0.0.7

## 0.0.6

### Patch Changes

- dc22a95: Add README files for all packages
- Updated dependencies [dc22a95]
  - @gqlbase/core@0.0.6
  - @gqlbase/shared@0.0.6

## 0.0.5

### Patch Changes

- acf3f62: Added ScalarsPlugin
- a53c785: Added ModelTypesGeneratorPlugin
  - @gqlbase/core@0.0.5
  - @gqlbase/shared@0.0.5

## 0.0.4

### Patch Changes

- deb9567: feat: base preset plugins
  - @gqlbase/core@0.0.4
  - @gqlbase/shared@0.0.4

## 0.0.2

### Patch Changes

- 68109c1: feat(plugins): added ModelPlugin
- Updated dependencies [52f4e5d]
- Updated dependencies [fbc977e]
- Updated dependencies [d09d42e]
- Updated dependencies [710da2f]
- Updated dependencies [68109c1]
- Updated dependencies [4cbe6d8]
  - @gqlbase/core@0.0.3
  - @gqlbase/shared@0.0.2
