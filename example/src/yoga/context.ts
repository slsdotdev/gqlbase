import type { dsql } from "../lib/dsql";

/**
 * The context graphql-yoga passes to every resolver, declared by augmenting the generated module. The resolvers in
 * this folder read `db` from it instead of importing a client, as a request-scoped client would be passed.
 */
declare module "../../generated/yoga/resolvers" {
  interface Context {
    db: typeof dsql;
    /** The members `Node.__resolveType` picked, in order, so the test can see it ran. */
    resolvedTypes: string[];
  }
}
