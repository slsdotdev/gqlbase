# Zod

_Audience: people validating data with Zod schemas generated from the GraphQL schema._

```js
import { zodSchemaGeneratorPlugin } from "gqlbase/plugins/zod";

plugins: [zodSchemaGeneratorPlugin({ generateArgumentSchemas: true })];
```

The plugin is `ZodSchemaGeneratorPlugin` (`packages/plugins/src/zod/ZodSchemaGeneratorPlugin/ZodSchemaGeneratorPlugin.ts`). It is not part of any preset. It writes `zod/schema.validators.ts`, which imports `* as z from "zod/v4"`.

| Option | Default | Description |
| --- | --- | --- |
| `fileName` | `"schema.validators.ts"` | File name inside `zod/`. |
| `emitOutput` | `false` | Also return the file content from `transform()` as `output.zodSchemas`. |
| `generateArgumentSchemas` | `false` | Also emit schemas for every input type used as a field argument, and their dependencies (filter and `orderBy` inputs, including those on `@hasMany` fields of non-model types, mutation inputs, custom inputs). |
| `scalars` | `{}` | Zod code per scalar name, used instead of the built-in mapping or the type hint. See [Scalars](#scalars). |

## What is generated

| Definition | Schema |
| --- | --- |
| enum `E` | `ESchema = z.enum([...])` |
| object or interface `T` | `TSchema = z.object({...})` |
| union `U` | `USchema = z.union([...])` |
| `@model` type `M` | `MSchema`, plus `CreateMInputSchema` and `UpdateMInputSchema` for the inputs it has, and `TInputSchema` for nested objects |
| input type `I` | `ISchema`, with `generateArgumentSchemas` or when a generated schema references `I` |
| `@oneOf` input `I` | `ISchema = z.union([z.strictObject({ a }), z.strictObject({ b }), ...])` |

- Root types, scalars, directive definitions and `@gqlbase_internal` definitions produce nothing.
- The object schemas describe what the server stores and reads, so they cover the same definitions as the [schema types](./configuration.md#schema-types) (`collectSchemaTypeDefinitions`): every definition the source declares, `@serverOnly` types and definitions only `@serverOnly` fields reach included. Definitions a plugin adds that nothing uses produce nothing.
- Schemas are emitted in dependency order, and cycles are wrapped in `z.lazy(...)`.
- Self-referencing inputs (for example `and: [XFilterInput]`) are built as a base object plus `.extend(...)`.
- A `@oneOf` input gets one strict object per field, holding that field as non-null. A value with no field, two fields or a `null` field fails.

### Object schemas (`<Type>Schema`)

- **Fields:** every non-internal field (`isSchemaTypeField`): `@serverOnly` and `@writeOnly` fields, relation keys and tenancy claims are kept, and so are `@clientOnly` fields. Relation fields are left out.
- `<Type>Schema` validates a stored row, not a client payload: it requires the non-null hidden fields, such as a relation key or a claim. Mutation arguments are validated with the create/update schemas below.
- **Nullability:** a nullable field becomes `.nullable().optional()`; nullable list items become `.nullable()`. `@semanticNonNull` counts as non-null.
- **Unknown keys are dropped.** Object schemas are plain `z.object`s, at every depth: `parse` returns only the declared fields and drops the rest without failing.

### Model create/update schemas

`Create<Model>InputSchema` and `Update<Model>InputSchema` guard the GraphQL `Create<Model>Input` and `Update<Model>Input`, and have exactly their fields. A model gets a schema only for the inputs it has: a `@clientOnly` model, a `@serverOnly` model and a model without the `create`/`update` operation get none.

- **Fields:** the fields of the GraphQL input (see [Models](./models.md#mutation-inputs)). Values the server sets, such as `@readOnly` and `@serverOnly` fields and relation keys, are not in the schemas: validate `args.input`, then add them.
- **Expressions** come from the model field, so `@constraint` applies, and the nullability says what SDL cannot:
  - create: `id` is `.optional()`, and so is a non-null field the create input leaves optional because the server fills it ([Models](./models.md#mutation-inputs)); other fields keep their nullability;
  - update: `id` is required; non-null fields become `.optional()`, so `null` is rejected; nullable fields become `.nullable().optional()`.
- **Non-model object fields** reference `<Type>InputSchema`, derived the same way from the nested `<Type>Input`. It has that input's fields, follows the create rules for every operation (a nested object is written whole), and is emitted with or without `generateArgumentSchemas`.
- A hand-written `Create<Model>Input` that the model reuses gets the same treatment, field by field. A field the model does not declare, or declares with another type, is read from the input; relation fields are always read from it. So `schedule: CreateEmployeeScheduleInput!` references `CreateEmployeeScheduleInputSchema`, which is emitted too.

The full comparison with the GraphQL inputs is in [Field visibility](./field-visibility.md).

## Which schema guards what

Each schema guards one boundary:

| Data | Schema | What it checks |
| --- | --- | --- |
| A client's mutation arguments | `Create<Model>InputSchema`, `Update<Model>InputSchema` | The GraphQL input's fields, with the model's `@constraint` rules. Never hidden fields. |
| Data passed between servers: a stored row, or a service's response to the API | `<Type>Schema` | The type's public and hidden fields, so a resolver gets the `@serverOnly` values it reads. |

What a client receives is not validated with Zod: the GraphQL schema leaves out the hidden fields.

A service that keeps fields of its own, which the API must not see, does not declare them in the schema. It types them itself (`Integration$OwnFields & { accessToken: string }`), and parses its response with `<Type>Schema`, which drops them. `example/src/lib/integrations.ts` does this. A field in the schema, even a `@serverOnly` one, is part of what the service returns to the API.


| Scalar | Zod |
| --- | --- |
| `ID`, `String` | `z.string()` |
| `Int` | `z.int()` |
| `Float` | `z.number()` |
| `Boolean` | `z.boolean()` |
| built-in gqlbase scalars | see [Scalars](./scalars.md#built-in-scalars) (`z.iso.datetime()`, `z.uuid()`, `z.email()`, …) |
| custom scalars | by type hint: `z.string()`, `z.number()`, `z.boolean()`, `z.record(z.string(), z.unknown())`, or `z.unknown()` |

The `scalars` option replaces the expression for a named scalar, whether it is custom, built into gqlbase or a GraphQL scalar. The value is Zod code on `z`, inserted as written, and is used wherever the scalar appears: fields, list items and arguments. `@constraint` checks are still appended to it. Names that are not scalars are ignored.

```js
zodSchemaGeneratorPlugin({
  scalars: {
    Currency: 'z.string().regex(/^[A-Z]{3}$/, "Expected an ISO 4217 code")',
  },
});
```

## Constraints

`@constraint(min, max, pattern)` appends `.min()`, `.max()` and `.regex()` to the field's leaf schema (see [Field visibility](./field-visibility.md#constraint)).

```graphql
type User @model {
  id: ID!
  name: String! @constraint(min: 3, max: 50)
}
```

```ts
export const UserSchema = z.object({
  id: z.string(),
  name: z.string().min(3).max(50),
});
```

## Related

- [Field visibility](./field-visibility.md)
- [Scalars](./scalars.md)
- [Models](./models.md)
- [Known gaps](../internals/known-gaps.md)
