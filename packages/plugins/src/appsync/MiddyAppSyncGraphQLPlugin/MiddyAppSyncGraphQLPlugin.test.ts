import { beforeAll, describe, expect, it } from "vitest";
import { createTransformer } from "@gqlbase/core";
import { appsyncPreset } from "../appSyncPreset.js";

describe("MiddyAppSyncGraphQLPlugin", () => {
  let content: string;

  beforeAll(() => {
    const output = createTransformer({ plugins: [appsyncPreset()] }).transform(/* GraphQL */ `
      enum Visibility {
        PUBLIC
        HIDDEN
      }

      enum Status {
        OPEN
        CLOSED
      }

      type Category @model {
        id: ID!
        name: String!
        status: Status!
        parent: Category @belongsTo
        importRef: String @writeOnly
        deletedAt: AWSDateTime @serverOnly
        visibility: Visibility @serverOnly
        meta: AWSJSON
      }

      type Tag {
        name: String!
      }

      type Query {
        purgeCategories: Int @serverOnly
        search(filter: AWSJSON): [Category!]!
      }
    `);

    content =
      output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
  });

  it("omits @serverOnly operations", () => {
    expect(content).toContain("getCategory: {");
    expect(content).not.toContain("purgeCategories");
  });

  it("omits types that are not in the output schema", () => {
    expect(content).not.toContain("Tag: {");
    expect(content).not.toMatch(/export type Tag\b/);
  });

  it("declares the AppSync version of a type from its own fields, without the hidden ones, and its relations", () => {
    expect(content).toMatch(
      /export type Category = WithTypename<Omit<Category\$OwnFields, "importRef" \| "deletedAt" \| "visibility" \| "parentId"> & \{\s+parent\?: Maybe<Category>;\s+\}, "Category">;/
    );
  });

  it("types source as <Type>$Source, with the hidden fields optional, since the parent's result leaves them out", () => {
    expect(content).toContain(
      'export type Category$Source = Category & Partial<Pick<Category$OwnFields, "importRef" | "deletedAt" | "visibility" | "parentId">>;'
    );
    expect(content).toMatch(/parent: \{\s+source: Category\$Source;/);
  });

  it("leaves hidden relation fields out of <Type>$Source", () => {
    const source = content.match(/export type Category\$Source = [^;]*;/)?.[0] ?? "";

    expect(source).toContain("parentId");
    expect(source).not.toMatch(/"parent"/);
  });

  it("declares no type of its own for a hidden field", () => {
    expect(content).not.toMatch(/export type Visibility\b/);
    expect(content).not.toMatch(/import type \{[^}]*\bVisibility\b/);
  });

  it("types arguments with the input side of a scalar", () => {
    expect(content).toMatch(
      /search: \{\s+source: null;\s+args: \{\s+filter\?: Maybe<Scalars\["AWSJSON"\]\["input"\]>;/
    );
  });

  it("re-exports the enums, inputs and scalars it uses, not the parts of objects", () => {
    const reExports =
      content.match(/export type \{[^}]*\} from "\.\.\/schema\.types\.js";/)?.[0] ?? "";

    expect(reExports).toMatch(/\bScalars\b/);
    expect(reExports).toMatch(/\bStatus\b/);
    expect(reExports).toMatch(/\bCreateCategoryInput\b/);
    expect(reExports).not.toContain("OwnFields");
    expect(content).toMatch(
      /import type \{[^}]*\bCategory\$OwnFields\b[^}]*\} from "\.\.\/schema\.types\.js";/
    );
  });

  it("exports the typename and override utilities", () => {
    expect(content).toMatch(
      /export type WithTypename<T, N extends string> = T & \{\s+__typename\?: N;\s+\};/
    );
    expect(content).toMatch(
      /export type WithRequiredTypename<T, N extends string> = T & \{\s+__typename: N;\s+\};/
    );
    expect(content).toContain(
      "export type WithOptional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;"
    );
    expect(content).toContain("export type Override<T, U> = Omit<T, keyof U> & U;");
  });

  describe("tenancy claims", () => {
    let resolverTypes: string;

    beforeAll(() => {
      const output = createTransformer({
        tenancy: { vendor: { claims: { vendorId: "ID" } } },
        plugins: [appsyncPreset()],
      }).transform(/* GraphQL */ `
        type Product @model @scope(name: vendor) {
          id: ID!
          name: String!
          category: Category @belongsTo
        }

        type Category @model {
          id: ID!
        }
      `);

      resolverTypes =
        output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
    });

    it("puts a claim on the resolver's <Type>$Source, optional though it is non-null", () => {
      expect(resolverTypes).toMatch(
        /export type Product\$Source = Product & Partial<Pick<Product\$OwnFields, "[^;]*\bvendorId\b/
      );
    });
  });

  describe("hidden fields", () => {
    let resolverTypes: string;

    beforeAll(() => {
      const output = createTransformer({ plugins: [appsyncPreset()] }).transform(/* GraphQL */ `
        type Address {
          city: String!
          geoHash: String @serverOnly
        }

        type ImportJob @model @serverOnly {
          id: ID!
        }

        interface DdbRecord {
          pk: String! @serverOnly
        }

        type Shelf implements DdbRecord @model {
          id: ID!
        }

        type Store @model {
          id: ID!
          address: Address!
        }
      `);

      resolverTypes =
        output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
    });

    it("overrides an own field that holds a type with hidden fields", () => {
      expect(resolverTypes).toContain(
        'export type Address = WithTypename<Omit<Address$OwnFields, "geoHash">, "Address">;'
      );
      expect(resolverTypes).toMatch(
        /export type Store = WithTypename<Override<Store\$OwnFields, \{\s+address: Address;\s+\}>, "Store">;/
      );
    });

    it("declares nothing for a @serverOnly type", () => {
      expect(resolverTypes).not.toContain("ImportJob");
    });

    it("declares nothing for an interface without public fields", () => {
      expect(resolverTypes).not.toContain("DdbRecord");
    });
  });

  describe("unions and interfaces", () => {
    let resolverTypes: string;

    beforeAll(() => {
      const output = createTransformer({ plugins: [appsyncPreset()] }).transform(/* GraphQL */ `
        interface Node {
          id: ID!
        }

        type Article implements Node @model {
          id: ID!
          title: String!
        }

        type Video implements Node @model {
          id: ID!
          url: String!
        }

        union FeedItem = Article | Video

        type Feed {
          items: [FeedItem!]!
          cursor: String
        }

        type Query {
          node(id: ID!): Node
          feed: Feed!
        }
      `);

      resolverTypes =
        output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
    });

    it("requires __typename on each member of a union", () => {
      expect(resolverTypes).toContain(
        'export type FeedItem = WithRequiredTypename<Article, "Article"> | WithRequiredTypename<Video, "Video">;'
      );
    });

    it("requires __typename on each type implementing an interface", () => {
      expect(resolverTypes).toContain(
        'export type Node = WithRequiredTypename<Article, "Article"> | WithRequiredTypename<Video, "Video">;'
      );
      expect(resolverTypes).toMatch(/node: \{\s+source: null;[^}]*\};\s+result: Maybe<Node>;/);
    });

    it("overrides an own field that holds a type AppSync changes", () => {
      expect(resolverTypes).toMatch(
        /export type Feed = WithTypename<Override<Feed\$OwnFields, \{\s+items: FeedItem\[\];\s+\}>, "Feed">;/
      );
      expect(resolverTypes).toMatch(
        /feed: \{\s+source: null;\s+args: Record<string, never>;\s+result: Feed;/
      );
    });

    it("reuses the own fields of a type AppSync does not change", () => {
      expect(resolverTypes).toContain(
        'export type Article = WithTypename<Article$OwnFields, "Article">;'
      );
    });
  });

  describe("@computed", () => {
    let resolverTypes: string;
    let allTypes: string;
    let files: { path: string; content: string }[];

    const schema = /* GraphQL */ `
      type Report @model {
        id: ID!
        title: String!
        summary: String! @computed
        score: Int! @computed @clientOnly
        author: Author @belongsTo
      }

      type Author @model {
        id: ID!
        name: String!
      }

      type Query {
        latest: [Report!]!
      }
    `;

    beforeAll(() => {
      const output = createTransformer({ plugins: [appsyncPreset()] }).transform(schema);
      const all = createTransformer({
        plugins: [appsyncPreset({ middyAppSync: { resolvers: "all" } })],
      }).transform(schema);

      files = output.files;
      resolverTypes =
        files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
      allTypes =
        all.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";
    });

    it("types a computed field, stored or not, next to relations", () => {
      expect(resolverTypes).toMatch(
        /summary: \{\s+source: Report\$Source;\s+args: Record<string, never>;\s+result: Scalars\["String"\]\["output"\];/
      );
      expect(resolverTypes).toMatch(/score: \{\s+source: Report\$Source;/);
      expect(resolverTypes).toMatch(/author: \{\s+source: Report\$Source;/);
      expect(resolverTypes).not.toMatch(/title: \{\s+source:/);
    });

    it("lets the parent's resolver leave computed fields out", () => {
      expect(resolverTypes).toMatch(
        /export type Report = WithTypename<WithOptional<Omit<Report\$OwnFields, "authorId">, "summary" \| "score"> & \{\s+author\?: Maybe<Author>;\s+\}, "Report">;/
      );
      expect(resolverTypes).toMatch(
        /latest: \{\s+source: null;\s+args: Record<string, never>;\s+result: Report\[\];/
      );
    });

    it("keeps a computed field in the schema, and removes the directive", () => {
      const types = files.find((file) => file.path === "schema.types.ts")?.content;

      expect(types).toMatch(/summary: Scalars\["String"\]\["output"\];/);

      for (const file of files) {
        expect(file.content).not.toContain("computed");
      }
    });

    it("types every public field with resolvers: all, and the same fields stay optional", () => {
      expect(allTypes).toMatch(/title: \{\s+source: Report\$Source;/);
      expect(allTypes).toMatch(
        /WithOptional<Omit<Report\$OwnFields, "authorId">, "summary" \| "score">/
      );
    });

    it("throws on an operation field, a relation field or a field outside the public schema", () => {
      const transform = (sdl: string) => () =>
        createTransformer({ plugins: [appsyncPreset()] }).transform(sdl);

      expect(
        transform(/* GraphQL */ `
          type Query {
            stats: Int @computed
          }
        `)
      ).toThrow(/@computed on Query.stats: the field is an operation field/);

      expect(
        transform(/* GraphQL */ `
          type Author @model {
            id: ID!
          }

          type Post @model {
            id: ID!
            author: Author @belongsTo @computed
          }
        `)
      ).toThrow(/@computed on Post.author: the field is a relation field/);

      expect(
        transform(/* GraphQL */ `
          type Post @model {
            id: ID!
            cache: String @serverOnly @computed
          }
        `)
      ).toThrow(/@computed on Post.cache: the field is not in the public schema/);
    });
  });

  it("names the source with $, so a schema type named <Type>Source does not clash", () => {
    const output = createTransformer({ plugins: [appsyncPreset()] }).transform(/* GraphQL */ `
      enum ProductSource {
        IMPORT
        MANUAL
      }

      type Product @model {
        id: ID!
        source: ProductSource!
        costPrice: Int @serverOnly
        vendor: Vendor @belongsTo
      }

      type Vendor @model {
        id: ID!
      }
    `);
    const types =
      output.files.find((file) => file.path === "appsync/middy-appsync.types.ts")?.content ?? "";

    expect(types).toMatch(
      /export type Product\$Source = Product & Partial<Pick<Product\$OwnFields, "costPrice" \| "vendorId">>;/
    );
    expect(types).toMatch(/vendor: \{\s+source: Product\$Source;/);
    expect(types).toMatch(
      /export type \{[^}]*\bProductSource\b[^}]*\} from "\.\.\/schema\.types\.js";/
    );
  });

  it("throws when the schema declares a utility type name", () => {
    expect(() =>
      createTransformer({ plugins: [appsyncPreset()] }).transform(/* GraphQL */ `
        type Override {
          id: ID!
        }

        type Query {
          override: Override
        }
      `)
    ).toThrow(/The schema declares Override, but the AppSync resolver types generate Override/);
  });
});
