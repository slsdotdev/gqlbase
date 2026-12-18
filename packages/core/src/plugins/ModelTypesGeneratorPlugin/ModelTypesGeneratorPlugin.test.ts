import { beforeAll, describe, expect, it } from "vitest";
import { TransformerContext } from "../../context/index.js";
import { DocumentNode, ObjectNode } from "../../definition/index.js";
import { ModelTypesGeneratorPlugin } from "./ModelTypesGeneratorPlugin.js";
import { createTransformer } from "../../transformer/index.js";

const generateTypes = (
  plugin: ModelTypesGeneratorPlugin,
  context: TransformerContext,
  schema: string
) => {
  context.finishWork();
  context.startWork(DocumentNode.fromSource(schema));

  plugin.before();

  const userNode = context.document.getNode("User") as ObjectNode;
  plugin.generate(userNode);

  return plugin.output().schemaTypes;
};

describe("ModelTypesGeneratorPlugin", () => {
  describe("basic type generation", () => {
    let plugin: ModelTypesGeneratorPlugin;
    let context: TransformerContext;

    beforeAll(() => {
      context = new TransformerContext();
      plugin = new ModelTypesGeneratorPlugin(context);
      context.registerPlugin(plugin);
    });

    it("generates nullable type for plain nullable fields", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            bio: String
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('bio?: Maybe<Scalars["String"]["output"]>');
    });

    it("generates non-null type for schema NonNull fields", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            id: ID!
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('id: Scalars["ID"]["output"]');
      expect(output).not.toMatch(/id\?/);
    });

    it("generates nullable list with nullable items: [String]", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String]
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('tags?: Maybe<Maybe<Scalars["String"]["output"]>[]>');
    });

    it("generates non-null list with non-null items: [String!]!", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String!]!
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('tags: Scalars["String"]["output"][]');
      expect(output).not.toMatch(/tags\?/);
    });

    it("generates non-null list with nullable items: [String]!", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String]!
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('tags: Maybe<Scalars["String"]["output"]>[]');
      expect(output).not.toMatch(/tags\?/);
    });

    it("generates nullable list with non-null items: [String!]", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String!]
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('tags?: Maybe<Scalars["String"]["output"][]>');
    });
  });

  describe("semantic nullability in type generation", () => {
    let plugin: ModelTypesGeneratorPlugin;
    let context: TransformerContext;

    beforeAll(() => {
      context = new TransformerContext();
      plugin = new ModelTypesGeneratorPlugin(context);
      context.registerPlugin(plugin);
    });

    it("generates non-null type for fields with @semanticNonNull", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            username: String @semanticNonNull
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('username: Scalars["String"]["output"]');
      expect(output).not.toMatch(/username\?/);
    });

    it("wraps list items with Maybe when only list level is @semanticNonNull", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String] @semanticNonNull
          }
          type Query {
            me: User
          }
        `
      );

      // level 0 non-null (directive), level 1 nullable (not specified)
      expect(output).toContain('tags: Maybe<Scalars["String"]["output"]>[]');
      expect(output).not.toMatch(/tags\?/);
    });

    it("generates fully non-null list when all levels are @semanticNonNull", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String] @semanticNonNull(levels: [0, 1])
          }
          type Query {
            me: User
          }
        `
      );

      expect(output).toContain('tags: Scalars["String"]["output"][]');
      expect(output).not.toMatch(/tags\?/);
      expect(output).not.toContain('Maybe<Scalars["String"]["output"]>[]');
    });

    it("generates nullable list with non-null items for @semanticNonNull(levels: [1])", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String] @semanticNonNull(levels: [1])
          }
          type Query {
            me: User
          }
        `
      );

      // level 0 nullable, level 1 non-null
      expect(output).toContain('tags?: Maybe<Scalars["String"]["output"][]>');
    });

    it("combines schema NonNull with @semanticNonNull on lists", () => {
      const output = generateTypes(
        plugin,
        context,
        /* GraphQL */ `
          type User {
            tags: [String!] @semanticNonNull
          }
          type Query {
            me: User
          }
        `
      );

      // level 0 covered by @semanticNonNull, level 1 covered by String!
      expect(output).toContain('tags: Scalars["String"]["output"][]');
      expect(output).not.toMatch(/tags\?/);
    });
  });
});

describe("ModelTypesGeneratorPlugin declared schema", () => {
  let content: string;

  beforeAll(() => {
    const output = createTransformer().transform(/* GraphQL */ `
      enum Visibility {
        PUBLIC
        HIDDEN
      }

      enum Unused {
        A
      }

      type Author @model {
        id: ID!
        name: String!
      }

      type Post @model {
        id: ID!
        title: String!
        author: Author @belongsTo
        importRef: String @writeOnly
        deletedAt: String @serverOnly
        visibility: Visibility @serverOnly
      }

      type ImportJob @model @serverOnly {
        id: ID!
        state: JobState!
      }

      enum JobState {
        QUEUED
        DONE
      }

      type Category @model {
        id: ID!
        lastImport: ImportJob @belongsTo
      }
    `);

    content = output.files.find((file) => file.path === "schema.types.ts")?.content ?? "";
  });

  it("keeps public fields", () => {
    expect(content).toMatch(
      /export type Post\$OwnFields = \{[^}]*title: Scalars\["String"\]\["output"\];/
    );
    expect(content).toMatch(
      /export type Post\$Relations = \{\s+author\?: Maybe<Author\$Full>;\s+\};/
    );
    expect(content).toContain("export type Post$Full = Post$OwnFields & Post$Relations;");
  });

  it("keeps @serverOnly and @writeOnly fields and relation keys", () => {
    const post = content.match(/export type Post\$OwnFields = \{[^}]*\}/)?.[0] ?? "";

    expect(post).toContain('authorId?: Maybe<Scalars["ID"]["output"]>;');
    expect(post).toContain('importRef?: Maybe<Scalars["String"]["output"]>;');
    expect(post).toContain('deletedAt?: Maybe<Scalars["String"]["output"]>;');
    expect(post).toContain("visibility?: Maybe<Visibility>;");
  });

  it("keeps a @serverOnly type, and the hidden relation that returns it", () => {
    expect(content).toMatch(/export type ImportJob\$OwnFields = \{[^}]*state: JobState;/);
    expect(content).toContain('export type JobState = "QUEUED" | "DONE";');
    expect(content).toMatch(/export type Category\$OwnFields = \{[^}]*lastImportId\?/);
    expect(content).toMatch(
      /export type Category\$Relations = \{\s+lastImport\?: Maybe<ImportJob\$Full>;\s+\};/
    );
  });

  it("keeps declared definitions that nothing public reaches", () => {
    expect(content).toContain('export type Visibility = "PUBLIC" | "HIDDEN";');
    expect(content).toContain('export type Unused = "A";');
    expect(content).toContain("export type CreatePostInput");
  });

  it("leaves out definitions a plugin adds that nothing uses", () => {
    expect(content).toContain("export type StringFilterInput");
    expect(content).not.toContain("export type IntFilterInput");
    expect(content).not.toContain("EmailAddress");
    expect(content).not.toContain("DateTimeFilterInput");
  });
});

describe("ModelTypesGeneratorPlugin parts", () => {
  let content: string;

  beforeAll(() => {
    const output = createTransformer().transform(/* GraphQL */ `
      scalar Json @gqlbase_typehint(type: object, input: string)

      interface Node {
        id: ID!
      }

      type Author implements Node @model {
        id: ID!
        name: String!
        posts: Post! @hasMany
      }

      type Post implements Node @model {
        id: ID!
        meta: Json
        price: Money!
        author: Author @belongsTo
      }

      type Money {
        amount: Int!
      }

      union FeedItem = Author | Post

      type Query {
        feed(filter: Json): [FeedItem!]!
        node(id: ID!): Node
      }
    `);

    content = output.files.find((file) => file.path === "schema.types.ts")?.content ?? "";
  });

  it("splits an object into its own fields, its relations, and both", () => {
    expect(content).toMatch(
      /export type Post\$OwnFields = \{\s+id: Scalars\["ID"\]\["output"\];\s+meta\?: Maybe<Scalars\["Json"\]\["output"\]>;\s+price: Money\$Full;\s+authorId\?: Maybe<Scalars\["ID"\]\["output"\]>;\s+\};/
    );
    expect(content).toMatch(
      /export type Post\$Relations = \{\s+author\?: Maybe<Author\$Full>;\s+\};/
    );
    expect(content).toContain("export type Post$Full = Post$OwnFields & Post$Relations;");
  });

  it("splits every object and interface the same way, with or without relations", () => {
    expect(content).toMatch(/export type Money\$Relations = \{\};/);
    expect(content).toContain("export type Money$Full = Money$OwnFields & Money$Relations;");
    expect(content).toContain("export type Node$Full = Node$OwnFields & Node$Relations;");
    expect(content).not.toMatch(/export (type|interface) (Post|Money|Node)(?![$\w])/);
  });

  it("types a relation as optional, whatever its nullability", () => {
    expect(content).toMatch(/export type Author\$Relations = \{\s+posts\?: Post\$Full\[\];/);
  });

  it("types a union as the full types of its members", () => {
    expect(content).toContain("export type FeedItem = Author$Full | Post$Full;");
  });

  it("maps each scalar to its input and output type", () => {
    expect(content).toMatch(/ID: \{\s+input: string;\s+output: string;\s+\};/);
    expect(content).toMatch(/Json: \{\s+input: string;\s+output: Record<string, unknown>;\s+\};/);
    expect(content).toMatch(
      /export type CreatePostInput = \{[^}]*meta\?: Maybe<Scalars\["Json"\]\["input"\]>;/
    );
  });

  it("names the parts with $, so a schema type named like a part does not clash", () => {
    const output = createTransformer().transform(/* GraphQL */ `
      type Post @model {
        id: ID!
      }

      type PostFull {
        id: ID!
      }

      type Query {
        full: PostFull
      }
    `);
    const types = output.files.find((file) => file.path === "schema.types.ts")?.content ?? "";

    expect(types).toContain("export type Post$Full = Post$OwnFields & Post$Relations;");
    expect(types).toContain("export type PostFull$Full = PostFull$OwnFields & PostFull$Relations;");
  });

  it("throws when the schema declares Maybe or Scalars", () => {
    expect(() =>
      createTransformer().transform(/* GraphQL */ `
        type Scalars {
          id: ID!
        }

        type Query {
          scalars: Scalars
        }
      `)
    ).toThrow(
      /The schema declares Scalars, but the schema types generate Scalars as the scalar map/
    );
  });
});

describe("ModelTypesGeneratorPlugin relation keys", () => {
  let content: string;

  beforeAll(() => {
    const output = createTransformer().transform(/* GraphQL */ `
      type Shelf @model {
        id: ID!
        books: [Book!] @hasMany
        notes: Note! @hasMany
      }

      type Book @model {
        id: ID!
      }

      type Note @model {
        id: ID!
      }
    `);

    content = output.files.find((file) => file.path === "schema.types.ts")?.content ?? "";
  });

  it("types the key a list @hasMany adds to its target", () => {
    expect(content).toMatch(
      /export type Book\$OwnFields = \{[^}]*shelfId\?: Maybe<Scalars\["ID"\]\["output"\]>;/
    );
  });

  it("types the key a bare @hasMany adds to its target", () => {
    expect(content).toMatch(
      /export type Note\$OwnFields = \{[^}]*shelfId\?: Maybe<Scalars\["ID"\]\["output"\]>;/
    );
  });
});
