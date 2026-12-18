# Field visibility

_Audience: people controlling where a field appears — public schema, inputs, filters, generated code, database._

The utility directives are declared by `UtilitiesPlugin` (`packages/core/src/plugins/UtilitiesPlugin/UtilitiesPlugin.ts`; predicates such as `isReadOnly` in `UtilitiesPlugin.utils.ts`), a core plugin. All of them go on `FIELD_DEFINITION`. `@serverOnly` and `@clientOnly` also go on `OBJECT` (see [On an object type](#on-an-object-type)), and `@constraint` also goes on `INPUT_FIELD_DEFINITION` and `ARGUMENT_DEFINITION`.

| Directive | Intent |
| --- | --- |
| `@readOnly` | Output only; never written through the API. |
| `@writeOnly` | Written through the API, never returned. |
| `@serverOnly` | Stored and used by the server; not part of the public API. |
| `@clientOnly` | Returned by the API but computed at runtime; not stored. |
| `@createOnly` | Accepted only when creating. |
| `@updateOnly` | Accepted only when updating. |
| `@filterOnly` | Accepted only in filters. |
| `@constraint(min, max, pattern)` | Validation rule consumed by generators (Zod today). |

`@computed`, declared by the AppSync capability, is not a visibility directive: it marks a field with its own resolver, and combines with any of these. `@computed @clientOnly` is computed on every read; `@computed` alone is a column that a resolver may compute while it is unset. See [AppSync → Computed fields](./appsync.md#computed-fields).

## What each generator does

Two core rules decide where a field goes:

- **The client schema:** `isPublicSchemaField(field, parent)` (`packages/core/src/plugins/SchemaGeneratorPlugin/SchemaGeneratorPlugin.utils.ts`). A field is public unless it is `@serverOnly`, `@writeOnly` or internal. The public SDL and the AppSync resolver types use it.
- **Server code:** `isSchemaTypeField(field, parent)` (`packages/core/src/plugins/ModelTypesGeneratorPlugin/ModelTypesGeneratorPlugin.utils.ts`). Every field but gqlbase's internal ones. The TS schema types and the Zod object schemas use it, since server code reads hidden fields too.

The inputs apply their own rules, and the Zod create/update schemas follow the inputs. The database and the AppSync `<Type>$Source` types describe the stored row. The table was derived from the code:

- **SDL**: `UtilitiesPlugin.cleanup` and `SchemaGeneratorPlugin`.
- **GraphQL inputs**: `ModelPlugin.utils.ts`; filters: `FilterPlugin.utils.ts`.
- **TS**: `ModelTypesGeneratorPlugin`.
- **Zod**: `ZodSchemaGeneratorPlugin`; its create/update schemas take their fields from the GraphQL inputs.
- **DB**: `DsqlBaseSchemaGeneratorPlugin`.

The entries were checked by running the transformer.

✓ = present, — = absent.

| Field marked | Public SDL type | Create input | Update / upsert input | Filter input | TS model type | Zod `<Type>Schema` | Zod `Create`/`Update…InputSchema` | DB column |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| *(nothing)* | ✓ | ✓ | ✓ (nullable) | ✓ | ✓ | ✓ | ✓ / ✓ | ✓ |
| `@readOnly` | ✓ | — | — | ✓ | ✓ | ✓ | — / — | ✓ |
| `@writeOnly` | — | ✓ | ✓ | — ¹ | ✓ | ✓ | ✓ / ✓ | ✓ |
| `@serverOnly` | — | — | — | — | ✓ | ✓ | — / — | ✓ |
| `@clientOnly` | ✓ | — | — | — | ✓ | ✓ | — / — | — |
| `@createOnly` | ✓ | ✓ | — | — ² | ✓ | ✓ | ✓ / — | ✓ |
| `@updateOnly` | ✓ | — | ✓ | — ² | ✓ | ✓ | — / ✓ | ✓ |
| `@filterOnly` | ✓ | — ² | — ² | ✓ | ✓ | ✓ | — / — ² | ✓ |
| relation field (`@hasOne`…) | ✓ | — | — | — | ✓ (optional, in `<Type>$Relations`) | — | — / — | relation, not a column |
| tenancy claim (added, `@serverOnly`, see [Tenancy](./tenancy.md)) | — | — | — | — | ✓ | ✓ | — / — | ✓ |
| relation key (added, `@serverOnly @writeOnly`) | — | — | — | — | ✓ | ✓ | — / — | ✓ |

1. Clients cannot filter on a value they cannot read. Add `@filterOnly` to a `@writeOnly` field to filter on it anyway.
2. The `…Only` directives combine. `@createOnly @filterOnly` puts a field in both the create input and the filter; the same applies to the Zod create/update schemas.

Notes:

- **"Public SDL type"** is the object type in `schema.graphql` and `appsync/schema.graphql`. `@writeOnly` and `@serverOnly` fields are removed during `cleanup`. The other utility directives are stripped and their fields kept.
- **Generators see the schema before cleanup.** Code generators run in the `generate` phase, which comes *before* `cleanup`, so they still see `@serverOnly` and `@writeOnly` fields and relation keys. The TS schema types, the Zod object schemas and the tables keep them; the AppSync resolver types leave them out with `isPublicSchemaField`, and `<Type>$Source` adds them back for a resolver's parent. See [Architecture](../internals/architecture.md).
- **Zod create/update schemas match the GraphQL inputs.** `Create<Model>InputSchema` has exactly the fields of `Create<Model>Input`, and the update schema those of `Update<Model>Input`. Values the server sets (`@readOnly`, `@serverOnly`, relation keys) are added by the resolver after validation.
- **The Middy AppSync resolver types** list only public fields, so `@serverOnly` operations get no entry, and each type's AppSync version omits its hidden fields. A resolver's `source` is typed `<Type>$Source` when the parent type has hidden stored fields, so resolvers can read relation keys and `@serverOnly` values from the parent row. They are optional there, since nothing makes the parent's resolver return them (see [AppSync](./appsync.md)).
- **Unused definitions are removed from the schemas, not from the types.** A type, input, enum, union or scalar that nothing public reaches is removed from `schema.graphql` and the AppSync schema (`collectPublicDefinitions`), and gets no AppSync resolver type. The TS schema types and Zod keep every definition the source declares, and everything reachable from those or from the operations through non-internal fields (`collectSchemaTypeDefinitions`). Definitions a plugin adds that nothing uses, such as the filter input of an unused scalar, stay out.
- **Directives stay on the type that declares them.** Visibility directives on a non-model object type apply to that type's own `<Type>Input` (see [Models](./models.md#mutation-inputs)); they are not inherited from the field that embeds it.

## On an object type

`@serverOnly` and `@clientOnly` can mark a whole object type. A field whose type is such an object inherits the directive (`UtilitiesPlugin.normalize`), so everything in the table above applies to it.

```graphql
type ImportJob @model @serverOnly { … }      # stored, never exposed
type ExchangeRate @model @clientOnly { … }   # resolved at runtime, never stored
type CategoryStats @clientOnly { … }

type Category @model {
  lastImport: ImportJob @belongsTo   # becomes @serverOnly: stored as lastImportId, not exposed
  stats: CategoryStats               # becomes @clientOnly: queryable, no column, no input entry
}
```

- **`@serverOnly` type.** Not in the output schema or the AppSync resolver types, not even as an implementor of a public interface such as `Node`. It is still stored and typed: dsqlbase, the TS schema types and the Zod object schemas generate it. On a `@model`, it keeps its table but gets **no operations** and no GraphQL inputs, so no Zod create/update schemas.
- **`@clientOnly` type.** In the output schema, never stored: no table, no Zod create/update schemas and no `<Type>Input`. On a `@model`, it gets **only the read operations** (`get`, `list`) of those configured, and resolvers provide the data.
- Fields on root types do not inherit `@clientOnly`: a query returning a client-only type is still a query.

## On an interface

An interface can share server fields between types, so they are declared once:

```graphql
interface DdbRecord {
  pk: String! @serverOnly
  sk: String! @serverOnly
}

type Post implements DdbRecord @model { … }   # gets pk and sk, stored and @serverOnly
```

An interface whose fields are all `@serverOnly` or `@writeOnly` has no public fields (`hasPublicFields`). It is removed from the output schema, and its implementors no longer implement it there (`UtilitiesPlugin.cleanup`). They keep its fields everywhere else, as hidden fields. It gets no AppSync resolver type. The TS schema types and the Zod object schemas still generate it (`DdbRecordOwnFields`, `DdbRecordSchema`).

A public field cannot return such an interface, because the client would have no field to select: the transform throws. A `@serverOnly` field can return it.

## `@constraint`

```graphql
directive @constraint(min: Float, max: Float, pattern: String)
  on FIELD_DEFINITION | INPUT_FIELD_DEFINITION | ARGUMENT_DEFINITION
```

Only the Zod generator reads it. It appends `.min(n)`, `.max(n)` and `.regex(/pattern/)` to the leaf schema: string length for strings, value for numbers. It applies to object schemas, the mutation input schemas (model create/update and nested `<Type>Input`) and, with `generateArgumentSchemas`, to other input schemas.

It is removed from the output schema everywhere it can appear: object and interface fields, input fields and arguments.

## Related

- [Models](./models.md)
- [Relations](./relations.md)
- [Zod](./zod.md)
- [Architecture](../internals/architecture.md)
- [Known gaps](../internals/known-gaps.md)
