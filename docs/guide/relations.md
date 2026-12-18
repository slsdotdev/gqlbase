# Relations

_Audience: people linking types with `@hasOne`, `@hasMany` and `@belongsTo`._

Relations are handled by `RelationsPlugin` (`packages/core/src/plugins/RelationsPlugin/RelationsPlugin.ts`, key rules in `RelationsPlugin.utils.ts` → `parseFieldRelation`), a core plugin.

```graphql
directive @hasOne(key: String) on FIELD_DEFINITION
directive @hasMany(key: String) on FIELD_DEFINITION
directive @belongsTo(key: String, discriminator: String) on FIELD_DEFINITION
```

A relation field says "this field is resolved from another record", linked by a **key field** that holds the related record's id. The plugin adds the key field where it belongs, reshapes `@hasMany` into a list or connection, and tells the other generators (TS types, Zod, database schema, resolver types) which fields are relations. A field may carry only one relation directive.

## Where the key goes

| Directive | Cardinality | Default key | Key field is added to | Key type |
| --- | --- | --- | --- | --- |
| `@belongsTo` | one | `<field>Id` | the type declaring the field (source) | the target's `id` type |
| `@hasOne` | one | `<ParentType>Id` (camelCase) | the target type | the source's `id` type |
| `@hasMany` | many | `<ParentType>Id` (camelCase) | the target type | the source's `id` type |

- `key:` overrides the name.
- If a field with that name already exists, it is kept as declared. Where `GUID` is involved its type must match the key type; see [`GUID`](./scalars.md#guid).
- Otherwise the added key field is marked `@serverOnly @writeOnly`: it exists on the stored record, in the schema types, the Zod object schema and the database table, but not in the public schema, the GraphQL inputs or the Zod create/update schemas.
- **Only a `@belongsTo` decides whether a key is required.** Its key is nullable when the relation field is nullable (after `@semanticNonNull`), and non-null otherwise.
- **A `@hasOne`/`@hasMany` adds a nullable key**, whatever its own nullability. Its nullability is about what it resolves, not what a target row must store: a target with a null key just isn't in any parent's relation. When the target has a `@belongsTo` that stores the same key, the inverse relation adds nothing and the `@belongsTo` decides, whatever the order of the types. To require a key without a `@belongsTo`, declare it.
- **Relations pair by key name.** A `@hasMany` and a `@belongsTo` are inverses only when they use the same key. `User.posts: [Post!]! @hasMany` adds `userId`, while `Post.author: User @belongsTo` adds `authorId`, so give one of them `key:` to pair them. The `@belongsTo` must then point back at the source: the same type, or a union or an interface that includes every object the source stands for. A `@belongsTo` with the same key that points elsewhere throws, since one column cannot hold two relations' ids.
- **A non-null `@hasOne` is a promise your writes keep.** `profile: Profile! @hasOne` says every `User` has a `Profile`, which no key on `Profile` can enforce. A `@belongsTo` on `Profile` constrains the other direction. If the resolver finds no row, GraphQL raises its usual non-null error, which `@semanticNonNull` turns into a field error.

```graphql
type User @model {
  id: ID!
  posts: Post @hasMany            # adds Post.userId
}

type Post @model {
  id: ID!
  author: User @belongsTo         # adds Post.authorId
  editor: User @belongsTo(key: "editorUserId")
}
```

Output schema (default options):

```graphql
type User {
  id: ID!
  posts(filter: PostFilterInput, orderBy: PostOrderByInput): [Post!]
}

type Post {
  id: ID!
  author: User
  editor: User
}
```

`Post.userId`, `Post.authorId` and `Post.editorUserId` are present in the `posts` table, `Post$OwnFields` in `schema.types.ts`, `PostSchema` in Zod and the AppSync resolver `Post$Source` type. They are absent from `schema.graphql`, the AppSync `Post` type and the Zod create/update schemas.

> **Choosing between `@hasOne` and `@belongsTo`.** Use `@belongsTo` when the current type stores the foreign key (`Post.author`). Use `@hasOne` when the *other* type stores a key pointing back (`User.profile: Profile @hasOne` puts `userId` on `Profile`).

### Fields on root types

On `Query` and `Subscription`, relation fields get no key (`key` is `null`). The relation directive only marks the field so that pagination and resolver generation treat it as a relation. `ModelPlugin` uses this for `get<Model>` (`@hasOne`) and `list<Models>` (`@hasMany`), and `NodeInterfacePlugin` uses it for `node` (`@hasOne`). `Mutation` is never processed.

### Keys only between stored types

A key is a stored column pointing at a stored row, so it is added only when **both ends are stored types**: a `@model` that is not `@clientOnly`. An interface or a union counts as stored when every type implementing it, or every member, is stored.

Any other relation is served by a resolver. It gets no key field, but keeps its list or connection shape and its arguments, and still counts as a relation for resolver generation.

| Source → target | Key |
| --- | --- |
| `@model` → `@model` | yes |
| root type (`Query`) → anything | no |
| plain type, with or without an `id` (`Viewer`) → `@model` | no |
| `@clientOnly` type → `@model` | no |
| `@model` → `@clientOnly` type or plain type | no |

```graphql
type Viewer {
  categories: Category @hasMany # no key on Category: a resolver lists them
}

extend type Query {
  viewer: Viewer!
}
```

When both ends are stored, the type that supplies the key's type needs an `id` field:
- for `@hasOne`/`@hasMany`, the source;
- for `@belongsTo`, the target.

Without one the transform throws, naming the relation and the type ("Relation Log.entries needs the id of Log for its key, but Log has no id field."), even when `key:` is given.

### `@clientOnly` relations

A relation field marked `@clientOnly` gets no key field, whatever its ends. It is still reshaped (list or connection), and still counts as a relation for resolver generation.

### `key:` on a relation without a key

A relation that gets no key field (not between two stored types, or `@clientOnly`) can still declare `key:`: the field its resolver queries by. It is not added, since a plain parent has no `id` to type it with, so **it must exist** on the type that would hold it: the target for `@hasOne`/`@hasMany`, every member of a union target, or the type declaring a `@belongsTo`. Otherwise the transform throws ("Viewer.orders declares key "userId", but Order has no field userId."). The check runs after every type is normalized, so a key another relation adds counts.

```graphql
type Viewer {
  orders: Order @hasMany(key: "userId") # Order must have userId, declared or added by User.orders
}
```

### In the generated types

A relation is resolved by its own resolver, so it is optional in every generated type, even when the schema field is non-null. The schema types keep relations apart from the type's own fields: `children: CategoryConnection!` is `children?: CategoryConnectionFull` in `Category$Relations`, not in `Category$OwnFields` (see [Configuration → Schema types](./configuration.md#schema-types)). The AppSync types keep them optional too (see [AppSync types](./appsync.md#appsync-types)).

## List shape

`@hasMany` fields are reshaped in `execute`:

| Setup | `posts: Post @hasMany` becomes | `posts: Post! @hasMany` becomes |
| --- | --- | --- |
| Default (`relay: false`) | `posts(filter: PostFilterInput, orderBy: PostOrderByInput): [Post!]` | `posts(filter: …, orderBy: …): [Post!]!` |
| `relay: true` | `posts(filter: PostFilterInput, orderBy: PostOrderByInput, first: Int, after: String): PostConnection!` | the same (see [Relay](./relay.md)) |

Without Relay, a `@hasMany` becomes a plain list. The list keeps the field's own nullability, including `@semanticNonNull`, and its items are always non-null. There are no pagination arguments: `first` and `after` belong to Relay connections. A type already written as a list (`posts: [Post] @hasMany`) is left as written.

Every `@hasMany` gets the `filter` and `orderBy` arguments, whatever its parent type (see [Models](./models.md#where-the-filter-is-accepted) and [Ordering](./models.md#ordering)).

`@hasOne` and `@belongsTo` fields keep their declared type.

## Union and interface targets

The target must be an object, interface or union type. A union stands for its members, and an interface for the object types implementing it. A relation to one is keyed only when every member is a stored model, as for an object target.

- **`@hasOne` / `@hasMany`** put the key on **every member**, typed with the source's id and nullable (unless a `@belongsTo` stores the same key; see above). Nothing is added to the interface itself.
- **`@belongsTo`** stores two fields on the source, both `@serverOnly @writeOnly` like any key:
  - the key, `<field>Id` (or `key:`), typed with the members' id type (`ID` when they differ);
  - the **discriminator**, `<field>Type` (or `discriminator:`), a `String` naming which member the row points at. The suffix is the [`discriminatorSuffix`](./configuration.md#transformer-options) option, `type` by default. Both fields are nullable as the relation is.
- **Members cannot mix `GUID` ids with others**: the key is a global id for all of them or for none. A mix throws.

```graphql
union Owner = Invoice | PaymentOrder

type Resource @model {
  id: GUID!
  owner: Owner @belongsTo          # adds ownerId: GUID, ownerType: String
}

type Invoice @model {
  id: GUID!
  resources: Resource @hasMany(key: "ownerId")
}
```

With `GUID` members, nothing has to set the discriminator: [dsqlbase](./dsqlbase.md#polymorphic-relations) fills it from the id written to the key. A client that sets the relation passes one id, which names its member; declare the key as a public field (`ownerId: GUID`) to let it.

**A member's reverse relation** (`Invoice.resources` above) correlates on the key alone: the discriminator is not part of the join. Ids are random uuids, so two members do not share one in practice. A resolver that filters with the parent's global id (`{ ownerId: { eq: source.id } }`) matches the discriminator too.

## Related

- [Models](./models.md)
- [Relay](./relay.md)
- [Field visibility](./field-visibility.md)
- [dsqlbase](./dsqlbase.md) — relation output
- [Known gaps](../internals/known-gaps.md)
