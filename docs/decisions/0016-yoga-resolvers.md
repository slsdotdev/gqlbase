# 0016 — graphql-yoga resolver builders

- **Date:** 2026-12-18
- **Status:** accepted
- **Proposal:** `yoga-resolvers.md`

## Context

gqlbase typed resolvers only for AWS AppSync, through `@middy-appsync/graphql`. A team serving the same schema with graphql-yoga got the schema types and Zod validators, but no typed resolver builders, no scalar implementations and nothing to merge resolver maps. The resolver types' building blocks (the API types under the schema's names, `<Type>$Source`, `Definition`, `@computed`) were not AppSync-specific, but lived in the middy plugin.

## Decision

- **`ResolverTypesGeneratorBase` in core** (`packages/core/src/plugins/ResolverTypesGeneratorBase/`) builds the API types, `<Type>$Source`, the `Definition` entries and `@computed`. `MiddyAppSyncGraphQLPlugin` and `GraphQLYogaPlugin` extend it, so both files declare the same types under the same names. `@computed` is declared by whichever resolver plugin runs first, and each validates it with the same rules.
- **`GraphQLYogaPlugin`** (`@gqlbase/plugins/yoga`) writes runtime code. `yoga/resolvers.ts` holds the API types, `Definition`, `AbstractTypes`, an empty `Context`, and the builders `object`, `query`, `mutation` and `subscription` (middy's names) and `defineResolvers`. `yoga/scalars.ts` holds `scalarResolvers`.
- **GraphQL's handler signature**, `(source, args, context, info)`. A handler may return any thenable. `authorize` and `batchResolve` are not carried over: they are AppSync concerns.
- **The context is declared by module augmentation** of the generated `Context` interface.
- **Scalars validate with graphql-scalars but keep the wire value.** Resolver arguments stay typed as the schema types' input side, the same as Zod and the database columns see them. `Time` maps to `LocalTime`, which accepts what `z.iso.time()` accepts. A custom scalar is mapped by export name (`scalars`), or passed through with a warning.
- **`__resolveType` is optional.** `defineResolvers` merges with `mergeResolvers` and fills in `__resolveType` from `__typename` for each union and interface without one. **`__typename` is optional**: a union or an interface is the plain union of its members' versions (`requireAbstractTypename` off in `ResolverTypesGeneratorBase`), so a resolver may return a stored row and let `__resolveType` name its type. The AppSync types keep requiring it, since AppSync resolves the member from `__typename` alone.
- The helpers the yoga file adds hold `$`. Only `Context`, `Definition` and `AbstractTypes` are reserved, and throw when the schema declares them.

## Rejected alternatives

- **Native graphql-scalars:** they parse dates to `Date`, URLs to `URL` and Timestamp to milliseconds, so yoga arguments would differ from the Zod schemas that validate them and the columns that store them.
- **A generic factory** (`createResolvers<Context>()`): another call site and import surface.
- **A config path to the context type:** a relative path to keep in step with the output directory.
- **A required `__resolveType`:** boilerplate for every abstract type when `__typename` already says the answer.
- **Requiring `__typename`, as the AppSync types do:** it forces a resolver to tag a value `__resolveType` could identify, such as a stored row that names its type elsewhere.
- **The yoga file importing the middy types:** it would tie yoga to the AppSync preset being registered.
- **A preset, or a `typeDefs` export:** users pass `schema.graphql` to `createSchema`.

## Consequences

- New subpath `@gqlbase/plugins/yoga` (and `gqlbase/plugins/yoga`). `minor` changeset in the fixed group; not breaking.
- The generated files import `graphql`, `graphql-scalars` and `@graphql-tools/merge`, which the user's project installs.
- Amends [0006](./0006-resolver-typings.md): `@computed` is no longer declared by the AppSync capability alone.

## Docs

- [GraphQL Yoga](../guide/yoga.md)
- [Scalars](../guide/scalars.md), [AppSync → Computed fields](../guide/appsync.md#computed-fields), [Install](../guide/install.md)
- [Architecture](../internals/architecture.md), [Plugin API → Producing files](../internals/plugin-api.md#producing-files), [Testing](../internals/testing.md)
