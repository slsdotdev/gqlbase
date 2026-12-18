# 0015 — Generated type parts are named `<Type>$<Part>`

- **Date:** 2026-12-18
- **Status:** accepted
- **Proposal:** `yoga-resolvers.md`

## Context

The schema types name each object's parts `<Type>OwnFields`, `<Type>Relations` and `<Type>Full`, and the resolver types add `<Type>Source`. These names live next to the schema's own, so a schema type such as `enum ProductSource` beside a `Product` model, or `type PostFull`, clashed with them. The transform threw and asked the user to rename a schema type to fit the generator. Each new resolver runtime would add its own names to that list.

## Decision

- **Parts are named `<Type>$<Part>`:** `Post$OwnFields`, `Post$Relations`, `Post$Full` and `Post$Source`. GraphQL names cannot hold `$`, so no schema type can clash with a part.
- **The per-type name checks are removed.** Fixed names (`Maybe`, `Scalars`, and the resolver utilities `WithTypename`, `WithRequiredTypename`, `WithOptional`, `Override`) still throw when the schema declares them.
- `getTypePartName(name, part)` in `packages/core/src/plugins/TypesGeneratorBase/TypesGeneratorBase.ts` builds every part name.

## Rejected alternatives

- **Type-only namespaces** (`Full.Post`, `Source.Post`) read well, but `Full`, `Source`, `OwnFields` and `Relations` would become reserved schema names.
- **Lookup maps** (`OwnFields["Post"]`) have the same reserved names and are wordier at the call site.
- **Keeping the suffixes, resolver `Source` only**: the schema types' parts clash the same way.

## Consequences

- Breaking: every import of a part is renamed. `minor` changeset in the fixed group, with a migration table.
- Schema types that were renamed to avoid a clash can take their names back.
- Amends [0006](./0006-resolver-typings.md) and [0013](./0013-schema-types-declared-shape.md): the part names they give are now spelled with `$`.

## Docs

- [Configuration → Schema types](../guide/configuration.md#schema-types), [Migrating generated part names](../guide/configuration.md#migrating-generated-part-names)
- [AppSync → AppSync types](../guide/appsync.md#appsync-types)
