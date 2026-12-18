# 0014 — dsqlbase 0.3: tenancy as row policies, a union per interface and union, no embedded objects

- **Date:** 2026-12-18
- **Status:** accepted
- **Proposal:** `dsqlbase-0-3.md`

## Context

dsqlbase 0.3.0 removed `tenantScope`, `$identityClaims` and `embedded()`. It added row policies (`table.policy()`, `sql.claim()`, `$withClaims()`, a `policies: { bypass }` client) and named unions that declare the columns their members share (`union(name, { members, columns })`). `guid()` now takes only a column name and learns what its ids name from the relations. Rows carry `__meta` and `__type` instead of `$$meta` and `$$key`. The dsqlbase generator emitted every removed API, so the generated schema no longer compiled. With a restrictive policy only, dsqlbase denies everything, because a command no permissive policy covers renders as `false`.

## Decision

- **Tenancy stays as it is in core.** `transform.tenancy` and `@scope` still only declare claim fields, which keeps core backend-neutral. The dsqlbase generator enforces them.
- **A scoped table gets two policies.** `<scope>_isolation` is restrictive: every claim column equals `sql.claim(<claim>)`. `<scope>_access` is permissive, `` sql`true` ``. A policy added by hand can only narrow access.
- **Claim columns are ordinary columns** of each table, `.readOnly().$onCreate(() => sql.claim(<claim>))`. A claim field with its own `@default(onCreate:)` throws.
- **Relation keys are `guid("<col>")`**, paired by their relations. A claim is no longer one column shared by every table of its scope.
- **Every interface and union whose members are all dsqlbase tables is a `union()`**, except `Node`, whether a relation targets it or not. Its columns are the fields every member stores identically, `.notNull()` when every member's column is. A relation's `to` names a shared column when there is one, and each member's column otherwise.
- **`@embedded` and core's `@sortable` are removed.** Object fields are `jsonb` documents. `<Type>FieldFilterInput` keeps `exists` only, since no backend filters a document by its members. This supersedes the nested `where` of [0004](./0004-filters-ordering-and-relation-keys.md).

Rejected:

- Replacing tenancy with policy-shaped config, or a `@policy` directive with TypeScript `using` / `check`. Hand-written policies on the exported tables cover the other cases without new schema surface.
- A single permissive isolation policy: a hand-added permissive policy would OR with it and widen access.
- Restrictive only: the table would refuse everything.
- A union of only the table members of a mixed union: a relation to it would miss members.
- Keeping `@embedded` as a no-op, or keeping `@sortable` for a future backend: nothing sets either.

## Consequences

- A breaking minor for `@gqlbase/core` and `@gqlbase/plugins`, and the generated schema needs `dsqlbase@^0.3`. Tables and columns are unchanged for tenancy. An `@embedded` field becomes one `jsonb` column, which existing tables have to migrate.
- A caller without a claim sees an empty table instead of an error.
- dsqlbase 0.3.0 does not add the discriminator when filtering a polymorphic key by a global id, and renders `contains` on `jsonb` as `LIKE`. Until it does, resolvers filter by the discriminator themselves, and list `contains` filters fail.

## Docs

- [Tenancy](../guide/tenancy.md#database)
- [dsqlbase](../guide/dsqlbase.md)
- [Models → Object fields](../guide/models.md#object-fields)
- [Configuration → Migrating to dsqlbase 0.3](../guide/configuration.md#migrating-to-dsqlbase-03)
