---
"@gqlbase/core": minor
"@gqlbase/plugins": minor
"gqlbase": minor
---

New `graphQLYogaPlugin` (`gqlbase/plugins/yoga`) generates resolver builders for serving the schema with graphql-yoga:

- `yoga/resolvers.ts` has the same API types as the AppSync resolver types, under the schema's names, plus a `Definition` of every typed field. It exports the builders `object`, `query`, `mutation` and `subscription`, which have the names `@middy-appsync/graphql` uses and GraphQL's `(source, args, context, info)` handler signature. `defineResolvers(...)` merges the resolver maps with `mergeResolvers` from `@graphql-tools/merge`, for `createSchema`.
- Declare your context type by augmenting the generated `Context` interface (`declare module "./generated/yoga/resolvers.js"`).
- Unions and interfaces take an optional `__resolveType(value, context, info)`. Without one, the value's `__typename` decides. Unlike the AppSync types, their values do not require `__typename`, so a resolver can return a stored row as it is and let `__resolveType` identify it.
- `yoga/scalars.ts` implements the schema's scalars with `graphql-scalars`. They validate input but pass resolvers the value the client sent: a `DateTime` stays a string, as the schema types, Zod and dsqlbase see it. Map custom scalars with `scalars: { Currency: "CurrencyResolver" }`.

`@computed` now works with either resolver plugin, or both. Install `graphql-yoga`, `graphql-scalars` and `@graphql-tools/merge` in the project that uses the output.

Read more: [GraphQL Yoga](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/yoga.md), [Scalars](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/scalars.md), [Install](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/install.md).
