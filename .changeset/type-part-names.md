---
"@gqlbase/core": minor
"@gqlbase/plugins": minor
---

**Breaking.** Generated per-type helper types are now named `<Type>$<Part>`, so they can no longer clash with your schema's own types. Before, a schema that declared `enum ProductSource` next to a `Product` model, or `type PostFull`, failed to transform.

- `schema.types.ts`: `PostOwnFields` → `Post$OwnFields`, `PostRelations` → `Post$Relations`, `PostFull` → `Post$Full`.
- `appsync/middy-appsync.types.ts`: `PostSource` → `Post$Source`.

Rename the imports in your code. A find-and-replace on each suffix is enough. `Maybe`, `Scalars` and the resolver utilities (`WithTypename`, `WithRequiredTypename`, `WithOptional`, `Override`) keep their names and still throw when your schema declares them.

Plugin authors can now extend `ResolverTypesGeneratorBase` from `@gqlbase/core/plugins` to generate resolver types for another runtime. `isComputed` and `ResolverDirective` are exported from the same module.

Read more: [Configuration → Migrating generated part names](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#migrating-generated-part-names), [Configuration → Schema types](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#schema-types), [AppSync → AppSync types](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/appsync.md#appsync-types).
