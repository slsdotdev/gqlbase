# dsqlbase

_Audience: people generating a [dsqlbase](https://github.com/slsdotdev/dsqlbase) schema (Aurora DSQL ORM) from their `@model` types._

```js
import { dsqlbase } from "gqlbase/plugins/dsql";

plugins: [dsqlbase()];
```

`dsqlbase(options)` returns `[dsqlBaseUtilsPlugin(), dsqlbaseSchemaGeneratorPlugin(options)]`. `DsqlBaseUtilsPlugin` (`packages/plugins/src/dsql/DsqlBaseUtilsPlugin/DsqlBaseUtilsPlugin.ts`) declares the [table directives](#indexes-and-unique-constraints) and the [column defaults](#column-defaults). The generator is `DsqlBaseSchemaGeneratorPlugin` (`packages/plugins/src/dsql/DsqlBaseSchemaGeneratorPlugin/DsqlBaseSchemaGeneratorPlugin.ts`). It writes `dsqlbase/schema.ts`, which imports builders from `dsqlbase/schema` and the types of object and list columns from `../schema.types.js` (`<Type>$OwnFields`, the stored shape without relations, `@serverOnly` members included), and re-exports those types. The schema types export every column type, `@serverOnly` objects included.

## Options

```js
dsqlbase({
  scalarMap: {
    Decimal: { type: "string", dataType: "numeric" },
  },
});
```

| Option | Default | Effect |
| --- | --- | --- |
| `scalarMap` | `{}` | `Record<scalarName, { type, dataType, options? }>`. `dataType` is the column builder: a `dsqlbase/schema` export (`numeric`, `varchar`, …) or the local `safeint`. `type` is the TS type used when the scalar is in a list (`array(…).$type<type[]>()`). `options` is passed as the builder's second argument. Takes precedence over the built-in mapping and the type hint. |
| `emitOutput` | `false` | Also return the file content as `output.dsqlBaseSchema`. |

`@gqlbase/plugins/dsql` exports the option types as `DsqlBaseSchemaGeneratorPluginOptions` and `DsqlBaseScalarConfig`.

## What is generated

```graphql
enum Status { OPEN CLOSED }

type User @model {
  id: ID!
  name: String!
  status: Status
  tags: [String]
  address: Address
  posts: Post @hasMany
}

type Address { city: String! zip: String }

type Post @model {
  id: ID!
  title: String!
  author: User @belongsTo
}
```

```ts
import { $enum, table, uuid, text, array, record, hasMany, belongsTo, relations } from "dsqlbase/schema";
import { type Address$OwnFields } from "../schema.types.js";
export type { Address$OwnFields } from "../schema.types.js";

export const statusEnum = $enum("status_enum", ["OPEN", "CLOSED"]);

export const users = table("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  status: statusEnum.column("status"),
  tags: array("tags").$type<string[]>(),
  address: record("address").$type<Address$OwnFields>(),
}).meta({ __typename: "User" as const });

export const posts = table("posts", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  userId: uuid("user_id"),
  authorId: uuid("author_id"),
}).meta({ __typename: "Post" as const });

export const userRelations = relations(users, {
  posts: hasMany(posts, { from: [users.columns.id], to: [posts.columns.userId] }),
});

export const postRelations = relations(posts, {
  author: belongsTo(users, { from: [posts.columns.authorId], to: [users.columns.id] }),
});
```

### Rules

- **Tables.** Every `@model` object becomes `table("<snake_plural>", {...})`, exported as `<camelPlural>`, except `@clientOnly` models, which are never stored. Non-model types produce no table. A `@serverOnly` model keeps its table. A model in a [tenancy](./tenancy.md#database) scope with claims gets its row policies after the table. With [data sources](./data-sources.md), only the models of the source with `type: "dsqlbase"` become tables; at most one source can have that type.
- **Columns.** Every field except `@gqlbase_internal`, `@clientOnly` and relation fields. `@serverOnly`, `@writeOnly` and `@readOnly` fields, and relation keys, are all columns. Column names are `snake_case` of the field name.
- **`id`.** Always `.primaryKey().defaultRandom()`, whatever its type. A `GUID` id is a `guid()` column; see [Global ids](#global-ids).
- **`__meta`.** Every table carries `.meta({ __typename: "<Type>" as const })`, so every row dsqlbase returns has `row.__meta.__typename`.
- **Defaults.** Only `id` has one unless the schema declares it; see [Column defaults](#column-defaults).
- **Not null.** `.notNull()` when the field is non-null or `@semanticNonNull`.
- **Scalars.** Mapped as in [Scalars](./scalars.md): `ID` → `uuid`, `String` → `text`, `Int` → `int`, `Float` → `real`, `Boolean` → `bool`, `DateTime` → `timestamp(…, { mode: "iso" })`, `SafeInt` → `safeint` (see below), … Custom scalars use `scalarMap`, then their type hint.
- **Enums.** An enum becomes `$enum("<snake>_enum", [...])` only when a non-list column of a stored model uses it; the column is `<camel>Enum.column("<col>")`. A list of enums is an `array()` column typed with the enum's TS type.
- **Lists.** Every list field, scalar, enum or object, becomes one `array(...)` column, a `jsonb` array typed `.$type<T[]>()`. Its `<Type>ListFilterInput` (`contains`, `exists`) runs as it is.
- **Other non-model object, interface or union fields.** One `record(...)` column, a `jsonb` document typed `.$type<Type>()`. There is no validation. It filters by `exists` only (see [Models](./models.md#filter-inputs)).
- **A field typed as another `@model` without a relation directive** throws "Unsupported field type".
- **Relations.** One `relations(table, {...})` per model, exported as `<camel>Relations`. A relation to a model in another data source keeps its key column but gets no relation, since there is no table to relate to:
  - `@belongsTo` → `belongsTo(target, { from: [source.key], to: [target.id] })`;
  - `@hasOne` / `@hasMany` → `hasOne` / `hasMany(target, { from: [source.id], to: [target.key] })`.
  - A Relay connection (or a plain `[T!]` list) is resolved back to its node type.
  - A union or interface target relates to its `union()`; see [Polymorphic relations](#polymorphic-relations). A plain-object target throws.

### `SafeInt` columns

dsqlbase's `bigint()` decodes to a JS `bigint`, but [`SafeInt`](./scalars.md#safeint) is typed `number`. So when a column is `SafeInt`, or a scalar mapped to `safeint` through `scalarMap`, the file declares a local builder and uses it for that column:

```ts
import { ColumnDefinition, type ColumnConfig } from "@dsqlbase/core";

const safeint = <const TName extends string>(name: TName) => new ColumnDefinition<TName, ColumnConfig<number, string>>(name, {
    dataType: "bigint",
    codec: { encode: value => value.toString(), decode: value => Number(value) }
});

export const invoices = table("invoices", {
  amount: safeint("amount").notNull(),
});
```

The builder and the `@dsqlbase/core` import are emitted only when a column uses them, so a schema without `SafeInt` needs only `dsqlbase`. `ColumnDefinition` is not re-exported from `dsqlbase/schema`, which is why the file imports `@dsqlbase/core` (see [Install](./install.md#what-the-generated-code-needs-at-runtime)).

### Not generated

Nothing below is emitted:
- `numeric` columns (unless through `scalarMap`);
- check constraints (from `@constraint`).

## Global ids

A model whose `id` is [`GUID`](./scalars.md#guid) is a dsqlbase **node**: its primary key is `guid("id")`, so ids leave dsqlbase as `guid:<base64url>`, naming the table by its schema alias (`products`) as well as the row. The database still holds a uuid, and switching a column between `uuid()` and `guid()` changes no DDL. See dsqlbase's global-ids guide for the format and the lookups.

```graphql
type Vendor @model {
  id: GUID!
  products: Product @hasMany
}

type Product @model {
  id: GUID!
  parent: Product @belongsTo
  category: Category @belongsTo
}

type Category @model {
  id: ID!
}
```

```ts
export const vendors = table("vendors", {
  id: guid("id").primaryKey().defaultRandom(),
}).meta({ __typename: "Vendor" as const });

export const products = table("products", {
  id: guid("id").primaryKey().defaultRandom(),
  vendorId: guid("vendor_id").notNull(),
  parentId: guid("parent_id"),
  categoryId: uuid("category_id"),
}).meta({ __typename: "Product" as const });
```

- **Relation keys** that hold a node's ids are `guid("<col>")`. dsqlbase names their ids through the relation that pairs them, so `product.vendorId === product.vendor.id`. dsqlbase requires both sides of a relation to agree, and they do by construction. A [tenancy claim](./tenancy.md#database) is a `guid()` in a table where it keys a node, and follows the claim's type elsewhere.
- **A key to a `GUID` model in another [data source](./data-sources.md)** is `text()`. `guid()` can only name a node in this schema, and the other source owns its ids, so the column stores one exactly as it is given (wrapped, as `node` needs it). Filter it with the same form.
- **Other keys** keep their own column. The key of a `@belongsTo` to a union is covered in [Polymorphic relations](#polymorphic-relations).
- **Any other `GUID` field throws**: `GUID` identifies a model. Use `UUID` or `ID`.
- **Reading by id.** `dsql.$findByGlobalId(id)` reads the row an id names, through the table's model client, so its [row policies](./tenancy.md#database) apply. Its rows carry `__type`, the schema alias, and `__meta.__typename`, the GraphQL type. A `Query.node` resolver returns `{ ...row, __typename: row.__meta.__typename }` (see [Relay](./relay.md#node-interface)).
- **Raw uuids are accepted** wherever a `guid()` column is, on writes and in filters. An id naming another node throws `GlobalIdError("key_mismatch")`.

## Polymorphic relations

Every interface and union whose members (or implementing types) are all tables of this source is a dsqlbase `union()`, exported under its schema alias, whether a relation targets it or not. `Node` is not, and neither is one with a member in another data source or a member that is not a model: a relation to it is left to a resolver, and its key columns stay.

```graphql
union Owner = Invoice | PaymentOrder

type Resource @model {
  id: GUID!
  owner: Owner @belongsTo
}

type Folder @model {
  id: GUID!
  documents: Document @hasMany   # interface Document, implemented by Invoice and PaymentOrder
}
```

```ts
export const resources = table("resources", {
  id: guid("id").primaryKey().defaultRandom(),
  ownerId: guid("owner_id"),
  ownerType: text("owner_type").$type<"invoices" | "paymentOrders">(),
}).meta({ __typename: "Resource" as const });

export const owners = union("owners", {
  members: { invoices, paymentOrders },
  columns: {
    id: guid("id").notNull(),
    title: text("title").notNull(),
    folderId: guid("folder_id"),
  },
});

export const resourceRelations = relations(resources, {
  owner: belongsTo(owners, {
    from: [resources.columns.ownerId],
    to: [owners.columns.id],
    discriminator: resources.columns.ownerType,
  }),
});

export const folderRelations = relations(folders, {
  documents: hasMany(documents, {
    from: [folders.columns.id],
    to: [documents.columns.folderId],
  }),
});
```

- **Shared columns.** A union declares the fields every member stores in the same column: the same column name, builder and type, relation keys included. Each is the bare builder call, `.notNull()` when every member's column is not null. A field the members store differently is left out, and is reached per member through dsqlbase's `on`. Shared fields are what a union filters, orders and selects by across its members.
- **The discriminator** (`<field>Type`, or the [`discriminatorSuffix`](./configuration.md#transformer-options) you set) is a `text` column typed with the members' schema aliases, which is what dsqlbase stores in it.
- **The key** of a `@belongsTo` is a keyless `guid()` when the members have `GUID` ids: dsqlbase wraps each id with the member its row names, and **writing a global id fills the discriminator**. Without `GUID` ids it is a plain column, and the discriminator must be written with it.
- **`to`.** A relation to a union names the union's shared column (`owners.columns.id`, `documents.columns.folderId`) when the members share it, and each member's own column otherwise (`{ invoices: [invoices.columns.folderId], … }`).
- **A member's reverse `@hasMany`** onto the polymorphic key (`Invoice.resources @hasMany(key: "ownerId")`) is a plain `hasMany`: dsqlbase correlates it on the id alone (see [Relations](./relations.md#union-and-interface-targets)). Filter by the discriminator as well when you list them, since dsqlbase 0.3.0 does not add it for you.
- **Rows** of a union carry `__type`, the member alias, and `__meta.__typename`, so a resolver returns `{ ...row, __typename: row.__meta.__typename }`. Every union is also a read-only client: `dsql.owners.findMany({ where: { title: … } })`.
- A union whose schema alias is already a table's throws; rename one of them.

## Column defaults

The dsqlbase plugins declare three field directives for the column modifiers dsqlbase has. Without `dsqlbase()`, they are not declared.

```graphql
directive @default(value: String, onCreate: String, onUpdate: String) on FIELD_DEFINITION
directive @defaultNow on FIELD_DEFINITION
directive @defaultRandom on FIELD_DEFINITION
```

```graphql
interface Timestamped {
  createdAt: DateTime! @readOnly @defaultNow
  updatedAt: DateTime! @readOnly @defaultNow @default(onUpdate: "() => new Date().toISOString()")
}

type Product implements Timestamped @model {
  id: ID!
  status: Status! @default(value: "\"ACTIVE\"")
  token: UUID! @defaultRandom
  slug: String! @default(onCreate: "() => crypto.randomUUID()")
}
```

```ts
status: statusEnum.column("status").notNull().default("ACTIVE"),
token: uuid("token").notNull().defaultRandom(),
slug: text("slug").notNull().$onCreate(() => crypto.randomUUID()),
createdAt: timestamp("created_at", { mode: "iso" }).notNull().defaultNow(),
updatedAt: timestamp("updated_at", { mode: "iso" }).notNull().defaultNow().$onUpdate(() => new Date().toISOString()),
```

| Directive | Column | Filled |
| --- | --- | --- |
| `@defaultNow` | `.defaultNow()`, on a `timestamp` column (`DateTime`, `Timestamp`) | by the database, on insert |
| `@defaultRandom` | `.defaultRandom()`, on a `uuid` or `guid` column (`ID`, `UUID`, `GUID`) | by the database, on insert |
| `@default(value:)` | `.default(<value>)` | by the database, on insert |
| `@default(onCreate:)` | `.$onCreate(<onCreate>)` | by the dsqlbase client, on every insert that leaves it out |
| `@default(onUpdate:)` | `.$onUpdate(<onUpdate>)` | by the dsqlbase client, on every update that leaves it out |

- **The arguments are TypeScript**, emitted as written: `value` is an expression (`"false"`, `"\"EUR\""`, `"{ amount: 0 }"`), and `onCreate` / `onUpdate` are functions returning the column's input value. Each is parsed during the transform, so a syntax error fails it; whether the value fits the column is checked when the generated file is typechecked. The code runs in `dsqlbase/schema.ts`, which imports nothing for it, so use globals (`Date`, `crypto`).
- **Database defaults and hooks.** A database default also covers rows written with raw SQL. A hook runs only through the dsqlbase client, and is the only way to set a value on update, since DSQL has no triggers. Hooks also write `@readOnly` columns.
- **Create inputs.** A field with a database default or `onCreate` is optional in `Create<Model>Input` and `Create<Model>InputSchema`, and stays non-null in the output type (see [Models](./models.md#mutation-inputs)). `onUpdate` alone changes no input.
- **Where they go:** a column of a dsqlbase table. On an interface, a default reaches the models that inherit the field; a model that redeclares the field declares its own.
- **The transform throws** on a type without columns (a plain object stored as a document, or a model in another data source), a relation or `@clientOnly` field, two database defaults on one field, `@default` without arguments, any default but `@defaultRandom` on `id` (already `.defaultRandom()`), and `@defaultNow` or `@defaultRandom` on a column of another type.

## Indexes and unique constraints

The dsqlbase plugins declare two table directives. They mirror the dsqlbase schema builders, so every option dsqlbase supports is available, and what dsqlbase requires (an index name) is required. Without `dsqlbase()`, the directives are not declared, and a schema that uses them fails validation.

```graphql
enum DsqlNullsOrder { FIRST LAST }
input DsqlIndexColumn { field: String!, nulls: DsqlNullsOrder }

directive @index(
  name: String!
  columns: [DsqlIndexColumn!]!
  unique: Boolean = false
  include: [String!]
  distinctNulls: Boolean
) repeatable on OBJECT

directive @unique(fields: [String!]) repeatable on OBJECT | FIELD_DEFINITION
```

```graphql
type Product @model
  @index(name: "products_vendor_slug_idx", unique: true, columns: [{ field: "vendorId" }, { field: "slug" }])
  @index(name: "products_created_idx", columns: [{ field: "createdAt", nulls: LAST }], include: ["status"])
  @unique(fields: ["vendorId", "sku"]) {
  id: ID!
  code: String! @unique
  …
}
```

| Directive | dsqlbase |
| --- | --- |
| `@index(name, columns, …)` on a type | `table.index(name, { unique })`, with `.columns(...)`, `.include(...)` and `.distinctNulls(...)` |
| `@unique(fields: [...])` on a type | `table.unique((c) => [...])`, a composite unique constraint |
| `@unique` on a field | `column.unique()` |

Rules, checked once relation keys and tenancy claims exist (`execute`):
- every name in `columns`, `include` and `fields`, and every `@unique` field, is a column of the table: a field of the type that is not a relation, not `@clientOnly`, and not a `jsonb` column (lists and other objects), which DSQL cannot index. Name a relation by its key field (`vendorId`). Tenancy claims are columns too, and are not added to indexes for you. A dotted path names no column;
- index names are unique across the schema;
- `@unique` on a type needs `fields`; on a field it takes none;
- the type is a dsqlbase table: a stored model (a `@model` that is not `@clientOnly`), in the `"dsqlbase"` data source when [data sources](./data-sources.md) are declared.

The generator emits a `@unique` field as `.unique()` on its column, and each `@index` and type-level `@unique` as its own statement after the table, since the builders return the index or constraint rather than the table:

```ts
export const products = table("products", {
  code: text("code").notNull().unique(),
  …
});
products.index("products_vendor_slug_idx", { unique: true }).columns(c => [c.vendorId, c.slug]);
products.index("products_created_idx").columns(c => [c.createdAt.nullsLast()]).include(c => [c.status]);
products.unique(c => [c.vendorId, c.sku]);
```

An index column has no sort direction, since DSQL refuses `ASC` / `DESC` on index keys. A column without `nulls` (nulls as Postgres orders them) emits nothing; `distinctNulls` is emitted only when given. The directives and their types are removed from the output schema.

## Filters and `orderBy`

The generated filter inputs use dsqlbase's operator names, so a `filter` argument is a dsqlbase `where` and an `orderBy` argument is a dsqlbase `orderBy`, with no translation:

```ts
const rows = await dsql.categories.findMany({
  where: withoutNulls(args.filter),
  orderBy: { ...withoutNulls(args.orderBy), id: "asc" },
});
```

- **Explicit `null`s.** GraphQL passes an omitted operand as absent and an explicit one as `null`; dsqlbase reads `null` as a value. Drop explicit `null`s, and the conditions they leave empty, before the call. The example's `withoutNulls` (`example/src/lib/filter.ts`) does this, and `example/test/where.types.ts` checks at compile time that the result is assignable to `where` and `orderBy`.
- **`between`** is typed `[low, high]` in the generated TS types and Zod schemas, matching dsqlbase.
- **Object fields** are `jsonb` documents and filter by `exists` only.
- **Lists.** dsqlbase 0.3.0 renders `contains` on a `jsonb` column as `LIKE`, which the database refuses; `exists` works.

## Related

- [Scalars](./scalars.md)
- [Relations](./relations.md)
- [Field visibility](./field-visibility.md)
- [Data sources](./data-sources.md)
- [Known gaps](../internals/known-gaps.md)
