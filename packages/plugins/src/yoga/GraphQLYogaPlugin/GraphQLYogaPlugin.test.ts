import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTransformer } from "@gqlbase/core";
import { Logger } from "@gqlbase/shared/logger";
import { appsyncPreset } from "../../appsync/appSyncPreset.js";
import { graphQLYogaPlugin } from "./GraphQLYogaPlugin.js";

const schema = /* GraphQL */ `
  scalar Decimal @gqlbase_typehint(type: string)
  scalar Currency @gqlbase_typehint(type: string)

  interface Named {
    name: String!
  }

  type Vendor implements Named @model {
    id: ID!
    name: String!
    products: [Product!]! @hasMany
    payouts: Payout! @hasMany
  }

  type Payout @model {
    id: ID!
    amount: Decimal!
    currency: Currency!
    paidAt: DateTime!
  }

  type Product implements Named @model {
    id: ID!
    name: String!
    opensAt: Time
    cost: Int @serverOnly
    reviewCount: Int @computed
  }

  union Hit = Vendor | Product

  type Query {
    search(query: String!, since: DateTime): [Hit!]!
  }

  type Subscription {
    productAdded(vendorId: ID!): Product!
  }
`;

describe("GraphQLYogaPlugin", () => {
  let resolvers: string;
  let scalars: string;
  let logger: Logger;

  beforeAll(() => {
    logger = vi.mockObject(Logger.prototype);

    const output = createTransformer({
      logger,
      plugins: [graphQLYogaPlugin({ scalars: { Currency: "CurrencyResolver" } })],
    }).transform(schema);

    resolvers = output.files.find((file) => file.path === "yoga/resolvers.ts")?.content ?? "";
    scalars = output.files.find((file) => file.path === "yoga/scalars.ts")?.content ?? "";
  });

  describe("resolvers.ts", () => {
    it("declares the API types under their schema names, as the AppSync resolver types do", () => {
      expect(resolvers).toMatch(
        /export type Product = WithTypename<WithOptional<Omit<Product\$OwnFields, "cost" \| "vendorId">, "reviewCount">, "Product">;/
      );
      expect(resolvers).toMatch(
        /export type Vendor = WithTypename<Vendor\$OwnFields & \{\s+products\?: Product\[\];\s+payouts\?: Payout\[\];\s+\}, "Vendor">;/
      );
      expect(resolvers).toContain(
        'export type Product$Source = Product & Partial<Pick<Product$OwnFields, "cost" | "vendorId">>;'
      );
    });

    it("types an operation with its arguments on the input side and a null source", () => {
      expect(resolvers).toMatch(
        /search: \{\s+source: null;\s+args: \{\s+query: Scalars\["String"\]\["input"\];\s+since\?: Maybe<Scalars\["DateTime"\]\["input"\]>;\s+\};\s+result: Hit\[\];/
      );
    });

    it("types a relation, list or bare @hasMany, with its parent as source", () => {
      expect(resolvers).toMatch(/products: \{\s+source: Vendor;[^}]*\};\s+result: Product\[\];/);
      expect(resolvers).toMatch(/payouts: \{\s+source: Vendor;[^}]*\};\s+result: Payout\[\];/);
    });

    it("types a @computed field, with the parent's source type when it has hidden fields", () => {
      expect(resolvers).toMatch(
        /reviewCount: \{\s+source: Product\$Source;\s+args: Record<string, never>;\s+result: Maybe<Scalars\["Int"\]\["output"\]>;/
      );
    });

    it("leaves fields without their own resolver out of Definition by default", () => {
      expect(resolvers).not.toMatch(/\bname: \{\s+source:/);
    });

    it("types a union or interface as its members, without requiring __typename", () => {
      expect(resolvers).toContain("export type Hit = Vendor | Product;");
      expect(resolvers).toContain("export type Named = Vendor | Product;");
      expect(resolvers).not.toContain("WithRequiredTypename<Vendor");
    });

    it("declares an empty Context to augment", () => {
      expect(resolvers).toMatch(/export interface Context \{\s*\}/);
    });

    it("lists the members of each union and interface in AbstractTypes", () => {
      expect(resolvers).toMatch(/Hit: \{\s+source: Hit;\s+members: "Vendor" \| "Product";\s+\};/);
      expect(resolvers).toMatch(
        /Named: \{\s+source: Named;\s+members: "Vendor" \| "Product";\s+\};/
      );
      expect(resolvers).toContain('const abstractTypeNames = ["Named", "Hit"];');
    });

    it("exports a builder for each root type the schema has", () => {
      expect(resolvers).toContain("export function object<T extends $TypeName>(");
      expect(resolvers).toContain(
        'export const query = (fields: $TypeFields<"Query">) => object("Query", fields);'
      );
      expect(resolvers).toContain(
        'export const mutation = (fields: $TypeFields<"Mutation">) => object("Mutation", fields);'
      );
      expect(resolvers).toContain(
        'export const subscription = (fields: $TypeFields<"Subscription">) => object("Subscription", fields);'
      );
    });

    it("merges resolvers with mergeResolvers, the scalars first", () => {
      expect(resolvers).toContain('import { mergeResolvers } from "@graphql-tools/merge";');
      expect(resolvers).toContain('import { scalarResolvers } from "./scalars.js";');
      expect(resolvers).toContain("mergeResolvers([scalarResolvers, ...parts.flat()])");
    });

    it("resolves a union or interface without __resolveType by __typename", () => {
      expect(resolvers).toContain(
        "resolvers.__resolveType ??= (value: { __typename?: string }) => value.__typename;"
      );
    });

    it("types resolvers with GraphQL's signature and the augmented Context", () => {
      expect(resolvers).toContain('import type { GraphQLResolveInfo } from "graphql";');
      expect(resolvers).toMatch(
        /export type \$FieldResolver<TSource, TArgs, TResult> = \(\s+source: TSource,\s+args: TArgs,\s+context: Context,\s+info: GraphQLResolveInfo\s+\) => \$MaybePromise<TResult>;/
      );
    });
  });

  describe("scalars.ts", () => {
    it("implements each built-in scalar with graphql-scalars, keeping the wire value", () => {
      expect(scalars).toContain('DateTime: keepValue("DateTime", DateTimeResolver),');
      expect(scalars).toContain("const keepValue = (name: string, scalar: GraphQLScalarType)");
    });

    it("implements Time with LocalTime, which takes a time without an offset as Zod does", () => {
      expect(scalars).toContain('Time: keepValue("Time", LocalTimeResolver),');
    });

    it("implements a mapped custom scalar", () => {
      expect(scalars).toContain('Currency: keepValue("Currency", CurrencyResolver),');
      expect(scalars).toMatch(
        /import \{ CurrencyResolver, DateTimeResolver, LocalTimeResolver \} from "graphql-scalars";/
      );
    });

    it("leaves an unmapped custom scalar out, with a warning", () => {
      expect(scalars).not.toContain("Decimal:");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining("scalar Decimal has no graphql-scalars mapping")
      );
    });
  });
});

describe("GraphQLYogaPlugin options and schemas", () => {
  it("types every public field with resolvers: all", () => {
    const output = createTransformer({
      plugins: [graphQLYogaPlugin({ resolvers: "all" })],
    }).transform(/* GraphQL */ `
      type Post @model {
        id: ID!
        title: String!
      }
    `);
    const content = output.files.find((file) => file.path === "yoga/resolvers.ts")?.content ?? "";

    expect(content).toMatch(
      /title: \{\s+source: Post;\s+args: Record<string, never>;\s+result: Scalars\["String"\]\["output"\];/
    );
  });

  it("exports no builder for a root type the schema does not have", () => {
    const output = createTransformer({ plugins: [graphQLYogaPlugin()] }).transform(/* GraphQL */ `
      type Query {
        ping: String
      }
    `);
    const content = output.files.find((file) => file.path === "yoga/resolvers.ts")?.content ?? "";
    const scalarsContent =
      output.files.find((file) => file.path === "yoga/scalars.ts")?.content ?? "";

    expect(content).toContain("export const query = ");
    expect(content).not.toContain("export const subscription = ");
    expect(content).not.toContain("export const mutation = ");
    expect(content).toMatch(/export interface AbstractTypes \{\s*\}/);
    expect(scalarsContent).toContain("export const scalarResolvers = {};");
    expect(scalarsContent).not.toContain("graphql-scalars");
  });

  it("throws when the schema declares a name the yoga file declares", () => {
    expect(() =>
      createTransformer({ plugins: [graphQLYogaPlugin()] }).transform(/* GraphQL */ `
        type Context {
          id: ID!
        }

        type Query {
          context: Context
        }
      `)
    ).toThrow(/The schema declares Context, but the yoga resolver types generate Context/);
  });

  it("throws when a scalars mapping is not an export name", () => {
    expect(() =>
      createTransformer({
        plugins: [graphQLYogaPlugin({ scalars: { Currency: "graphql-scalars/Currency" } })],
      })
    ).toThrow(/scalars.Currency must name a graphql-scalars export/);
  });

  it("validates @computed with the same rules as the AppSync resolver types", () => {
    expect(() =>
      createTransformer({ plugins: [graphQLYogaPlugin()] }).transform(/* GraphQL */ `
        type Query {
          stats: Int @computed
        }
      `)
    ).toThrow(/@computed on Query.stats: the field is an operation field/);
  });

  it("runs next to the AppSync resolver types, which share @computed", () => {
    const output = createTransformer({
      plugins: [appsyncPreset(), graphQLYogaPlugin()],
    }).transform(/* GraphQL */ `
      type Report @model {
        id: ID!
        summary: String @computed
      }
    `);
    const yoga = output.files.find((file) => file.path === "yoga/resolvers.ts")?.content ?? "";
    const middy =
      output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";

    expect(yoga).toMatch(/summary: \{\s+source: Report;/);
    expect(middy).toMatch(/summary: \{\s+source: Report;/);
    expect(output.schema).not.toContain("@computed");
  });
});
