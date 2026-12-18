# GraphQL Yoga

_Audience: people serving the generated schema with graphql-yoga and writing its resolvers._

```js
import { graphQLYogaPlugin } from "gqlbase/plugins/yoga";

graphQLYogaPlugin({ scalars: { Currency: "CurrencyResolver" } });
```

Defined in `packages/plugins/src/yoga/GraphQLYogaPlugin/GraphQLYogaPlugin.ts`. The plugin writes two files of runtime code, which import packages your project installs:

```bash
npm install graphql-yoga graphql-scalars @graphql-tools/merge
```

| Option | Default | Description |
| --- | --- | --- |
| `resolvers` | `"declared"` | `"declared"` or `"all"`. See [`Definition`](#definition). |
| `scalars` | `{}` | Scalar name → the name of a `graphql-scalars` export, for a custom scalar or to override a built-in. See [Scalars](#scalars). |

## Serving the schema

```ts
import { readFileSync } from "node:fs";
import { createSchema, createYoga } from "graphql-yoga";
import { defineResolvers } from "./generated/yoga/resolvers.js";
import { categoryResolvers } from "./resolvers/category.js";

const typeDefs = readFileSync(new URL("./generated/schema.graphql", import.meta.url), "utf8");

export const yoga = createYoga({
  schema: createSchema({ typeDefs, resolvers: defineResolvers(categoryResolvers) }),
  context: () => ({ db }),
});
```

`typeDefs` is the client schema, `schema.graphql`. It prints `GUID` as `ID` and declares the scalars the schema uses, which `yoga/scalars.ts` implements.

## Context

`yoga/resolvers.ts` exports an empty `Context` interface. Declare what your `context` factory returns by augmenting that module, from any file your resolvers import:

```ts
import type { Db } from "./db.js";

declare module "./generated/yoga/resolvers.js" {
  interface Context {
    db: Db;
  }
}
```

Every resolver and `__resolveType` receives it as `context`.

## Resolvers

The builders have the names `@middy-appsync/graphql` uses, so resolver code moves between the two runtimes with few changes. Handlers keep GraphQL's signature, `(source, args, context, info)`:

```ts
import { mutation, object, query, subscription } from "./generated/yoga/resolvers.js";

export const categoryQueries = query({
  getCategory: (source, args, context) => context.db.categories.findOne({ where: { id: args.id } }),
});

export const categoryFields = object("Category", {
  parent: (source, args, context) =>
    source.parentId ? context.db.categories.findOne({ where: { id: source.parentId } }) : null,
});
```

- **`object(typeName, fields)`** takes the type's fields from [`Definition`](#definition). A field is a bare function or `{ resolve }`. A field with no entry, or an argument the field does not declare, is a type error.
- **`query`, `mutation` and `subscription`** are `object("Query", …)` and the like. One is exported only when the schema has that root type.
- **A handler may return a value, a `Promise` or any thenable**, such as a query builder: graphql-js awaits it.
- **`defineResolvers(...parts)`** merges the maps (or arrays of maps) with `mergeResolvers` from `@graphql-tools/merge`, adds the [scalars](#scalars) and the default [`__resolveType`](#unions-and-interfaces), and returns the resolvers for `createSchema`.

There is no `authorize` or `batchResolve`, which are AppSync concerns. In yoga, authorization belongs in the context or a yoga plugin, and batching in a DataLoader on the context.

### Subscriptions

A subscription field takes `subscribe`, which returns the event stream. Without `resolve`, each event must be `{ [field]: result }`. With `resolve`, each event is passed to it and it returns the result:

```ts
export const inventorySubscriptions = subscription({
  inventoryAlert: {
    subscribe: (source, args, context) => context.pubsub.subscribe(`inventory:${args.vendorId}`),
    resolve: (event) => event as LiveEvent,
  },
});
```

### Unions and interfaces

A union or an interface takes `__resolveType(value, context, info)`, which returns the name of the member the value is:

```ts
// node returns stored rows as they are; a dsqlbase row names its type in __meta.
export const nodeType = object("Node", {
  __resolveType: (value) => (value as NodeRow).__meta.__typename,
});
```

`__typename` is therefore optional here: a union or an interface is the plain union of its members (`type Node = Category | Product | …`), so a resolver may return a stored row as it is. The AppSync types require it, since AppSync has no type resolver.

`__resolveType` is optional too. For each union and interface without one, `defineResolvers` reads the value's `__typename`, so values must carry it, or the operation fails with graphql-js's "must resolve to an Object type" error.

## Resolver types

`yoga/resolvers.ts` declares the same API types as the AppSync resolver types, under the schema's names: the `WithTypename`, `WithRequiredTypename`, `WithOptional` and `Override` utilities, one version of each public object, interface and union, and `<Type>$Source` for a parent with hidden fields. They are described in [AppSync → AppSync types](./appsync.md#appsync-types), with one difference: a union or an interface does not require `__typename` (see [Unions and interfaces](#unions-and-interfaces)). Enums, inputs and `Scalars` are re-exported from the schema types, so resolver code imports every type from this file.

### `Definition`

```ts
export interface Definition {
  Query: {
    getCategory: { source: null; args: { id: Scalars["ID"]["input"] }; result: Maybe<Category> };
  };
  Category: {
    parent: { source: Category$Source; args: Record<string, never>; result: Maybe<Category> };
  };
}

export interface AbstractTypes {
  LiveEvent: { source: LiveEvent; members: "InventoryLowStockEvent" | "InventoryOutOfStockEvent" };
}
```

`Definition` follows the same rules as the AppSync one ([AppSync → `Definition`](./appsync.md#definition)):

- `source` is `null` for root types, and otherwise what the parent's resolver returned.
- `args` use the input side of each scalar, and `result` the output side.
- With `resolvers: "declared"`, only the fields of the root types, relation fields and [`@computed`](./appsync.md#computed-fields) fields get an entry. With `"all"`, every public field does.

An entry only lets a resolver be written: a field without a resolver reads its value from `source`.

`AbstractTypes` lists each union, and each interface public types implement, with the names `__resolveType` may return.

The names `yoga/resolvers.ts` adds besides the API types hold `$` (`$TypeFields`, `$FieldResolver`), which no GraphQL name can, except `Context`, `Definition` and `AbstractTypes`. A schema type with one of those names, or a utility's, throws.

## Scalars

`yoga/scalars.ts` exports `scalarResolvers`, one scalar for each scalar of the client schema. Each **validates with `graphql-scalars` but keeps the wire value**:

- an argument reaches the resolver as the string or number the client sent;
- a value a resolver returns is validated and sent as it is.

`graphql-scalars` would parse dates to `Date`, URLs to `URL` and Timestamp to milliseconds. Keeping the wire value keeps resolver arguments as the [schema types](./configuration.md#schema-types) type them, and the same as the Zod schemas and database columns see them. A resolver may still return a `Date` for `DateTime` or `Date`: it is sent as the ISO string.

| Scalar | `graphql-scalars` export |
| --- | --- |
| `DateTime` | `DateTimeResolver` |
| `Date` | `DateResolver` |
| `Time` | `LocalTimeResolver`: `HH:mm[:ss[.SSS]]`, without an offset, as Zod's `z.iso.time()` |
| `Timestamp` | `TimestampResolver` (any number passes; the value stays seconds) |
| `SafeInt` | `SafeIntResolver` |
| `UUID` | `UUIDResolver` |
| `GUID` | none: printed as `ID` |
| `URL` | `URLResolver` |
| `EmailAddress` | `EmailAddressResolver` |
| `PhoneNumber` | `PhoneNumberResolver` |
| `IPAddress` | `IPResolver` |
| `JSON` | `JSONObjectResolver` |

`scalars` maps any other scalar, or overrides a built-in, by export name: `scalars: { Currency: "CurrencyResolver" }`. A custom scalar without a mapping gets no implementation, so graphql-js passes its values through unvalidated, and the transform logs a warning naming it. Validate such values in the resolver, with the generated Zod schemas.

## Related

- [AppSync](./appsync.md): the same API types, and `@computed`
- [Scalars](./scalars.md)
- [Zod](./zod.md)
- [Field visibility](./field-visibility.md)
