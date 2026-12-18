import { PGlite } from "@electric-sql/pglite";
import { createMigrationRunner, getSerializedSchemaObjects } from "@dsqlbase/migration";
import { createClient } from "dsqlbase";
import { createPgLiteSession } from "dsqlbase/pglite";
import * as schema from "../../generated/dsqlbase/schema";

/**
 * The example is never deployed, so it runs on an in-memory PGlite database. Every process (and
 * every Vitest test file) gets its own empty database; call `migrate()` before using it.
 */
const session = createPgLiteSession(new PGlite("memory://"));

/**
 * Policed, as a request handler's client should be: the generated row policies hide every tenant row unless a client
 * derived with the caller's claims (`userDb`, `vendorDb`, `callerDb` in `./claims`) matches it. Inserts fill the claim
 * columns from the same claims.
 */
export const dsql = createClient({ session, schema });

/**
 * Bypasses the row policies, for reads meant to cross tenants: public search and product stats, and test setup.
 * Inserting still needs claims (`dsqlUnscoped.$withClaims(...)`), since nothing else fills the claim columns.
 */
export const dsqlUnscoped = createClient({ session, schema, policies: { bypass: true } });

export const migrate = async () => {
  const runner = createMigrationRunner(session);
  const definitions = getSerializedSchemaObjects(Object.values(schema));

  await runner.run(definitions, { asyncIndexes: false, allow: { destructive: true } });
};
