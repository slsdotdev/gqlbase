---
"@gqlbase/core": minor
"@gqlbase/plugins": minor
---

**Breaking.** The dsqlbase plugins now generate a schema for dsqlbase 0.3. Upgrade `dsqlbase`, `@dsqlbase/core` and `@dsqlbase/migration` to `^0.3` along with this release.

- **Tenancy is enforced with row policies.** Tenancy scopes and `@scope` are unchanged. Each table in a scope with claims is now a plain `table()` rather than `<scope>Scope.table()`. Its claim columns are `.readOnly().$onCreate(() => sql.claim("<claim>"))`. The table gets two policies: a restrictive `<scope>_isolation`, which matches every claim column against the request's claims, and a permissive `<scope>_access`. Derive clients with `$withClaims(...)` instead of `$identityClaims(...)`. Read across tenants with `createClient({ policies: { bypass: true } })` instead of `tenancy: { enforce: false }`. A caller missing a claim now sees no rows instead of getting an error. A claim field that declares `@default(onCreate:)` now throws. The tables and columns do not change, so no migration runs.
- **Every interface and union whose members are all dsqlbase tables is now a `union()`**, except `Node`, even when no relation targets it. Its shape is `union("<alias>", { members, columns })`, where `columns` holds the fields every member stores the same way. A relation into it uses a shared column when there is one.
- **Relation keys are `guid("<col>")`.** dsqlbase now names their ids through the relations. A tenancy claim is a `guid()` only in tables where it keys a node. In other tables it reads back as a raw uuid.
- **`@embedded` is removed**, because dsqlbase no longer has `embedded()`. A field of that type is now one `jsonb` document (`record()`). An existing table needs a new column, a backfill and a switch.
- **`@sortable` is removed**, and so is ordering by the members of an object field.
- **`<Type>FieldFilterInput` now has `exists` only.** The nested `where` on an object field's members is gone, since no backend can run it.
- Rows from dsqlbase carry `__meta` and `__type`, formerly `$$meta` and `$$key`. A `node` resolver now returns `{ ...row, __typename: row.__meta.__typename }`.

Read more: [Configuration → Migrating to dsqlbase 0.3](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/configuration.md#migrating-to-dsqlbase-03), [Tenancy → Database](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/tenancy.md#database), [dsqlbase → Polymorphic relations](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/dsqlbase.md#polymorphic-relations), [Models → Object fields](https://github.com/slsdotdev/gqlbase/blob/main/docs/guide/models.md#object-fields).
