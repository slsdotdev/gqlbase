# Tenancy

_Audience: people whose records belong to a tenant (a workspace, a vendor, a user) and must be scoped by it._

```js
defineConfig({
  transform: {
    tenancy: {
      workspace: { default: true, claims: { workspaceId: "ID" } },
      global: { claims: null },
    },
  },
});
```

A **scope** names the claims that a scoped model carries. A **claim** is a field holding the tenant's id, such as `workspaceId`. The ORM fills it from the caller's identity, so it is never part of the API. gqlbase only declares the claims. Who may read or bypass them (admins, public reads, roles) is an access policy for the ORM and the resolvers, not for the schema.

The `tenancy` [transformer option](./configuration.md#transformer-options) registers the core `TenancyPlugin` (`packages/core/src/plugins/TenancyPlugin/TenancyPlugin.ts`), right after `ModelPlugin`. Without it, `@scope` is not declared, and a schema that uses it fails validation.

## Scopes

| Key | Type | Description |
| --- | --- | --- |
| `claims` | `Record<string, string> \| null` | Claim field name → scalar type name. `null` is a scope without claims, for global models. |
| `default` | `boolean` | Puts every stored model without `@scope` in this scope. At most one scope is the default. |

With no default scope, a model is in no scope unless it says so. Nothing is added to existing models when `tenancy` is first configured, unless a scope is the default.

The config is checked when the transformer is created, and the transform throws on:
- more than one default scope;
- a scope name that is not a GraphQL enum value;
- `claims: {}` (use `claims: null`);
- a claim name with different types in two scopes;
- a claim type that is not a scalar (built-in or declared).

## `@scope`

```graphql
enum TenancyScope { workspace global }   # the keys of transform.tenancy
directive @scope(name: TenancyScope!) on OBJECT
```

```graphql
type Invoice @model { … }                         # the default scope: gets workspaceId
type Currency @model @scope(name: global) { … }   # no claims
```

- `@scope` goes on stored models: a `@model` that is not `@clientOnly`. A `@serverOnly` model can be scoped. On any other type it throws, and so does a name that is not a declared scope.
- A model is in one scope. A scope can declare several claims.
- `@scope` and `TenancyScope` are removed from the output schema.

## Claim fields

Each claim of a model's scope is added to the model as a non-null `@serverOnly` field:

```graphql
# Before
type Invoice @model {
  id: ID!
}

# After (before cleanup)
type Invoice @model {
  id: ID!
  workspaceId: ID! @serverOnly
}
```

- Since it is `@serverOnly`, a claim follows that row of the [field visibility](./field-visibility.md) table. It is in the database table, the schema types, the Zod object schema and the AppSync `<Type>Source` type (optional there), so server code and resolvers can read it from a row. It is not in the public schema, the inputs, the filters or the Zod create/update schemas.
- **Claims are added before any other plugin normalizes the schema.** A relation keyed on a claim (`Workspace.invoices: Invoice @hasMany(key: "workspaceId")`) reuses the claim field, and the field stays `@serverOnly`, not `@writeOnly`, so it never reaches an input.
- **A model can declare the claim field itself**, for example to expose it: `workspaceId: ID! @readOnly`. The field is kept as declared, but it must have the claim's type and be non-null, or the transform throws.

For generators, `getScope(model, context.options)` from `@gqlbase/core/plugins` returns `{ name, claims }` for a model in a scope with claims, and `null` otherwise. It reads `@scope`, so call it before `cleanup`, for example in `generate`.

## Database

The dsqlbase generator stores each claim as a column of its table, and enforces the scope with dsqlbase row policies (`table.policy()`; see dsqlbase's policies guide):

```ts
import { sql } from "dsqlbase";

export const products = table("products", {
  id: guid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  vendorId: guid("vendor_id").notNull().readOnly().$onCreate(() => sql.claim("vendorId")),
}).meta({ __typename: "Product" as const });

products.policy("vendor_isolation", {
  as: "restrictive",
  using: (t) => sql`${t.vendorId} = ${sql.claim("vendorId")}`,
});

products.policy("vendor_access", {
  using: sql`true`,
});
```

- **Claim columns.** Each claim is a column of every table in its scope, generated like any other field: a key to a [node](./dsqlbase.md#global-ids) is a `guid()`, anything else follows the claim's type. It is `.readOnly()`, so the client never writes it, and `.$onCreate(() => sql.claim("<claim>"))`, so every insert fills it from the request's claims. A claim field with its own `@default(onCreate:)` throws.
- **`<scope>_isolation`** is a restrictive policy: every claim column equals the request's claim, ANDed. It applies to every command, every join level, union branch, count, page and node lookup.
- **`<scope>_access`** is a permissive policy that lets every row through. dsqlbase denies a command no permissive policy covers, so without it the table would refuse everything. With it, access is exactly the isolation policy.
- **A scope without claims, or no scope,** gets no policy: the table is unrestricted.
- **No index is added.** Declare one that leads with the claim, with [`@index`](./dsqlbase.md#indexes-and-unique-constraints).
- **More policies** are added by hand on the exported tables, in a module imported before the client is created. A restrictive one narrows access further (`products.policy("published_only", { as: "restrictive", for: "select", using: … })`). A permissive one changes nothing, since `<scope>_access` already lets every row through.

### What it means for the client

dsqlbase enforces the policies on the client, not in the database:

- **A request handler** derives a client per caller with `dsql.$withClaims({ vendorId })`. Reads see only the caller's rows, inserts fill the claim columns, and an update or delete of another tenant's row changes nothing and returns `null`.
- **A claim the caller lacks** renders as `NULL`, which matches no row, so the table looks empty. An insert writes `NULL` into a `NOT NULL` claim column, which the database refuses.
- **A process meant to read across tenants**, such as public search or a worker, uses a client created with `policies: { bypass: true }`. Inserting through it still needs claims (`.$withClaims(...)`), since nothing else fills the claim columns.
- **Raw `$query` and `$execute`** are never policed.

The example wires both in `example/src/lib/dsql.ts` and `example/src/lib/claims.ts`.

## Related

- [Decision 0005](../decisions/0005-tenancy-scopes.md)
- [Decision 0014](../decisions/0014-dsqlbase-0-3-policies-and-unions.md)
- [Field visibility](./field-visibility.md)
- [Configuration](./configuration.md#transformer-options)
- [dsqlbase](./dsqlbase.md)
