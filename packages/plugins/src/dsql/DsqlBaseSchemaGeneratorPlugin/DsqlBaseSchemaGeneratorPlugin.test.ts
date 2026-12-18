import { beforeAll, describe, expect, it } from "vitest";
import { createTransformer } from "@gqlbase/core";
import { zodSchemaGeneratorPlugin } from "../../zod/index.js";
import { dsqlbase } from "../index.js";

describe("type-level visibility in stored outputs", () => {
  let tables: string;
  let validators: string;
  let types: string;

  beforeAll(() => {
    const output = createTransformer({
      plugins: [dsqlbase(), zodSchemaGeneratorPlugin()],
    }).transform(/* GraphQL */ `
      type ImportMeta @serverOnly {
        rows: Int!
      }

      type Address {
        city: String!
        geoHash: String @serverOnly
      }

      type ImportJob @model @serverOnly {
        id: ID!
        source: String!
        meta: ImportMeta
      }

      type ExchangeRate @model @clientOnly {
        id: ID!
        rate: Float!
      }

      enum Status {
        ACTIVE
      }

      enum Tag {
        NEW
      }

      enum Unused {
        A
      }

      type Category @model {
        id: ID!
        status: Status
        tags: [Tag!]
        address: Address
        lastImport: ImportJob @belongsTo
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
    validators =
      output.files.find((file) => file.path === "zod/schema.validators.ts")?.content ?? "";
    types = output.files.find((file) => file.path === "schema.types.ts")?.content ?? "";
  });

  it("keeps a table for a @serverOnly model, with a row schema and no input schemas", () => {
    expect(tables).toContain('table("import_jobs"');
    expect(tables).toContain('lastImportId: uuid("last_import_id")');
    expect(validators).toContain("export const ImportJobSchema");
    expect(validators).not.toContain("CreateImportJobInputSchema");
  });

  it("gives a @clientOnly model no table and no create/update schemas", () => {
    expect(tables).not.toContain("exchange_rates");
    expect(validators).toContain("export const ExchangeRateSchema");
    expect(validators).not.toContain("CreateExchangeRateInputSchema");
    expect(validators).not.toContain("UpdateExchangeRateInputSchema");
  });

  it("emits $enum only for enums a column uses", () => {
    expect(tables).toContain('$enum("status_enum"');
    expect(tables).not.toContain("tag_enum");
    expect(tables).not.toContain("unused_enum");
  });

  it("imports and re-exports public column types from the schema types", () => {
    expect(tables).toMatch(
      /import \{[^}]*type Address\$OwnFields[^}]*\} from "\.\.\/schema\.types\.js";/
    );
    expect(tables).toMatch(
      /export type \{[^}]*\bAddress\$OwnFields\b[^}]*\} from "\.\.\/schema\.types\.js";/
    );
  });

  it("types a column with the stored shape, @serverOnly members included", () => {
    expect(tables).toContain('record("address").$type<Address$OwnFields>()');
    expect(types).toMatch(
      /export type Address\$OwnFields = \{[^}]*geoHash\?: Maybe<Scalars\["String"\]\["output"\]>;/
    );
  });

  it("imports the column type of a @serverOnly type from the schema types", () => {
    expect(tables).toContain('record("meta").$type<ImportMeta$OwnFields>()');
    expect(tables).toMatch(
      /import \{[^}]*type ImportMeta\$OwnFields[^}]*\} from "\.\.\/schema\.types\.js";/
    );
    expect(tables).not.toMatch(/export type ImportMeta = /);
  });
});

describe("tenancy policies", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      tenancy: {
        vendor: { claims: { vendorId: "UUID" } },
        user: { claims: { userId: "UUID", orgId: "UUID" } },
        global: { claims: null },
      },
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      type Vendor @model {
        id: GUID!
        products: Product @hasMany
      }

      type Product @model @scope(name: vendor) {
        id: GUID!
        name: String!
      }

      type Schedule @model @scope(name: vendor) {
        id: ID!
      }

      type Cart @model @scope(name: user) {
        id: ID!
      }

      type Currency @model @scope(name: global) {
        id: ID!
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("emits every scoped model as a plain table, with its claim columns", () => {
    expect(tables).toContain('export const products = table("products", {');
    expect(tables).toContain('export const carts = table("carts", {');
    expect(tables).not.toContain("tenantScope");
  });

  it("fills a claim column from the request's claims and keeps it out of the client's writes", () => {
    expect(tables).toContain(
      'vendorId: uuid("vendor_id").notNull().readOnly().$onCreate(() => sql.claim("vendorId"))'
    );
    expect(tables).toContain(
      'orgId: uuid("org_id").notNull().readOnly().$onCreate(() => sql.claim("orgId"))'
    );
  });

  it("keeps a claim that keys a node a guid column", () => {
    expect(tables).toContain(
      'vendorId: guid("vendor_id").notNull().readOnly().$onCreate(() => sql.claim("vendorId"))'
    );
    expect(tables).toContain("to: [products.columns.vendorId]");
  });

  it("isolates a scoped table with a restrictive policy on every claim", () => {
    expect(tables).toMatch(
      /products\.policy\("vendor_isolation", \{\s+as: "restrictive",\s+using: \(t\) => sql`\$\{t\.vendorId\} = \$\{sql\.claim\("vendorId"\)\}`\s+\}\);/
    );
    expect(tables).toContain(
      'using: (t) => sql`${t.userId} = ${sql.claim("userId")} AND ${t.orgId} = ${sql.claim("orgId")}`'
    );
  });

  it("lets the isolated rows through with a permissive policy", () => {
    expect(tables).toMatch(/carts\.policy\("user_access", \{\s+using: sql`true`\s+\}\);/);
  });

  it("gives a model in a scope without claims, or in none, no policy", () => {
    expect(tables).not.toMatch(/(currencies|vendors)\.policy/);
    expect(tables).not.toContain("global_");
  });

  it("imports sql from dsqlbase", () => {
    expect(tables).toContain('import { sql } from "dsqlbase";');
  });
});

describe("tenancy policies: errors", () => {
  it("rejects an onCreate default on a claim", () => {
    expect(() =>
      createTransformer({
        tenancy: { vendor: { claims: { vendorId: "UUID" } } },
        plugins: [dsqlbase()],
      }).transform(/* GraphQL */ `
        type Product @model @scope(name: vendor) {
          id: ID!
          vendorId: UUID! @readOnly @default(onCreate: "() => crypto.randomUUID()")
        }
      `)
    ).toThrow(/Product.vendorId is a tenancy claim/);
  });
});

describe("tenancy policies: without tenancy", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({ plugins: [dsqlbase()] }).transform(/* GraphQL */ `
      type Product @model {
        id: ID!
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("emits no policy and does not import sql", () => {
    expect(tables).not.toContain(".policy(");
    expect(tables).not.toContain('from "dsqlbase";');
  });
});

describe("indexes and unique constraints", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      tenancy: { vendor: { claims: { vendorId: "ID" } } },
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      type Product
        @model
        @scope(name: vendor)
        @index(
          name: "products_vendor_slug_idx"
          unique: true
          columns: [{ field: "vendorId" }, { field: "slug" }]
        )
        @index(
          name: "products_created_idx"
          columns: [{ field: "createdAt", nulls: LAST }]
          include: ["status"]
          distinctNulls: false
        )
        @unique(fields: ["vendorId", "sku"]) {
        id: ID!
        slug: String!
        sku: String!
        code: String! @unique
        status: String
        createdAt: String
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("marks a @unique field's column unique", () => {
    expect(tables).toContain('code: text("code").notNull().unique()');
  });

  it("emits a unique index, on a tenancy claim and a field", () => {
    expect(tables).toContain(
      'products.index("products_vendor_slug_idx", { unique: true }).columns(c => [c.vendorId, c.slug]);'
    );
  });

  it("emits per-column order, include and distinctNulls", () => {
    expect(tables).toContain(
      'products.index("products_created_idx").columns(c => [c.createdAt.nullsLast()]).include(c => [c.status]).distinctNulls(false);'
    );
  });

  it("emits a composite unique constraint", () => {
    expect(tables).toContain("products.unique(c => [c.vendorId, c.sku]);");
  });

  it("declares them after the table", () => {
    expect(tables.indexOf("products.index(")).toBeGreaterThan(
      tables.indexOf('export const products = table("products"')
    );
  });
});

describe("data sources", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      dataSources: {
        db: { type: "dsqlbase", default: true },
        integrations: { type: "service" },
      },
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      enum IntegrationKind {
        ACCOUNTING
      }

      type Vendor @model {
        id: ID!
        integrations: [Integration!]! @hasMany
        primaryIntegration: Integration @belongsTo
      }

      type Integration @model @dataSource(name: integrations) {
        id: ID!
        kind: IntegrationKind!
        vendor: Vendor @belongsTo
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("emits a table only for the models of a dsqlbase source", () => {
    expect(tables).toContain('export const vendors = table("vendors"');
    expect(tables).not.toContain("integrations = table(");
  });

  it("keeps the key column of a relation into another source, without the relation", () => {
    expect(tables).toMatch(/primaryIntegrationId: \w+\("primary_integration_id"\)/);
    expect(tables).not.toMatch(/primaryIntegration: belongsTo/);
    expect(tables).not.toMatch(/integrations: hasMany/);
  });

  it("emits only the enums its own tables use", () => {
    expect(tables).not.toContain("IntegrationKind");
  });
});

describe("data sources: errors", () => {
  it("rejects two dsqlbase sources", () => {
    expect(() =>
      createTransformer({
        dataSources: {
          a: { type: "dsqlbase", default: true },
          b: { type: "dsqlbase" },
        },
        plugins: [dsqlbase()],
      })
    ).toThrow(/Only one data source can have type "dsqlbase"; a, b do/);
  });

  it("rejects table directives on a model in another source", () => {
    expect(() =>
      createTransformer({
        dataSources: {
          db: { type: "dsqlbase", default: true },
          integrations: { type: "service" },
        },
        plugins: [dsqlbase()],
      }).transform(/* GraphQL */ `
        type Integration
          @model
          @dataSource(name: integrations)
          @index(name: "by_kind", columns: [{ field: "kind" }]) {
          id: ID!
          kind: String!
        }
      `)
    ).toThrow(/@index and @unique apply to dsqlbase tables.*Integration is not one/);
  });
});

describe("global ids", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      tenancy: { vendor: { claims: { vendorId: "UUID" } } },
      dataSources: {
        db: { type: "dsqlbase", default: true },
        integrations: { type: "service" },
      },
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      type Vendor @model {
        id: GUID!
        products: Product @hasMany
      }

      type Product @model @scope(name: vendor) {
        id: GUID!
        parent: Product @belongsTo
        category: Category @belongsTo
        integration: Integration @belongsTo
      }

      type Category @model {
        id: ID!
      }

      type Integration @model @dataSource(name: integrations) {
        id: GUID!
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("emits a GUID id as a guid primary key", () => {
    expect(tables).toContain('id: guid("id").primaryKey().defaultRandom()');
    expect(tables).toContain('id: uuid("id").primaryKey().defaultRandom()');
  });

  it("emits a key to a node as a guid, named by its relation", () => {
    expect(tables).toContain('parentId: guid("parent_id")');
    expect(tables).toContain("to: [products.columns.id]");
  });

  it("emits a claim that keys a node as a guid, whatever the claim's type", () => {
    expect(tables).toContain('vendorId: guid("vendor_id").notNull()');
  });

  it("keeps a key to a model that is not a node a plain column", () => {
    expect(tables).toContain('categoryId: uuid("category_id")');
  });

  it("emits a key to a GUID model in another data source as text, the id as that source gives it", () => {
    expect(tables).toContain('integrationId: text("integration_id")');
  });

  it("puts __typename in every table's meta", () => {
    expect(tables).toMatch(
      /table\("products", \{[^;]*\}\)\.meta\(\{ __typename: "Product" as const \}\)/
    );
    expect(tables).toMatch(
      /table\("categories", \{[^;]*\}\)\.meta\(\{ __typename: "Category" as const \}\)/
    );
  });
});

describe("global ids: errors", () => {
  it("rejects a GUID field that is neither an id nor a relation key", () => {
    expect(() =>
      createTransformer({ plugins: [dsqlbase()] }).transform(/* GraphQL */ `
        type Vendor @model {
          id: GUID!
          ownerRef: GUID
        }
      `)
    ).toThrow(/Vendor.ownerRef is a GUID, which identifies a model/);
  });
});

describe("polymorphic relations", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({ plugins: [dsqlbase()] }).transform(/* GraphQL */ `
      union Owner = Invoice | PaymentOrder

      interface Document {
        title: String!
      }

      type Invoice implements Document @model {
        id: GUID!
        title: String!
        resources: Resource @hasMany(key: "ownerId")
      }

      type PaymentOrder implements Document @model {
        id: GUID!
        title: String!
      }

      type Resource @model {
        id: GUID!
        owner: Owner @belongsTo
      }

      type Folder @model {
        id: GUID!
        documents: Document @hasMany
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("exports a named union of the members, with the columns they share", () => {
    expect(tables).toMatch(
      /export const owners = union\("owners", \{\s+members: \{ invoices, paymentOrders \},\s+columns: \{\s+id: guid\("id"\)\.notNull\(\),\s+title: text\("title"\)\.notNull\(\),\s+folderId: guid\("folder_id"\)\s+\}\s+\}\);/
    );
    expect(tables).toMatch(/export const documents = union\("documents", \{/);
  });

  it("declares the unions after the tables", () => {
    expect(tables.indexOf("export const owners")).toBeGreaterThan(
      tables.indexOf("export const folders")
    );
  });

  it("stores a @belongsTo to a union as a keyless guid and a discriminator typed by the member aliases", () => {
    expect(tables).toContain('ownerId: guid("owner_id")');
    expect(tables).toContain('ownerType: text("owner_type").$type<"invoices" | "paymentOrders">()');
  });

  it("relates a @belongsTo to the union through the discriminator", () => {
    expect(tables).toMatch(
      /owner: belongsTo\(owners, \{\s+from: \[resources\.columns\.ownerId\],\s+to: \[owners\.columns\.id\],\s+discriminator: resources\.columns\.ownerType\s+\}\)/
    );
  });

  it("relates a @hasMany to an interface through the key its members share", () => {
    expect(tables).toMatch(
      /documents: hasMany\(documents, \{\s+from: \[folders\.columns\.id\],\s+to: \[documents\.columns\.folderId\]\s+\}\)/
    );
    expect(tables).toContain('folderId: guid("folder_id")');
  });

  it("keeps a member's reverse relation on the polymorphic key", () => {
    expect(tables).toMatch(
      /resources: hasMany\(resources, \{\s+from: \[invoices\.columns\.id\],\s+to: \[resources\.columns\.ownerId\]\s+\}\)/
    );
  });
});

describe("polymorphic relations: shared keys and discriminatorSuffix", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      discriminatorSuffix: "kind",
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      union Owner = Invoice | PaymentOrder

      type Invoice @model {
        id: GUID!
        resources: [Resource!]! @hasMany(key: "ownerId")
      }

      type PaymentOrder @model {
        id: GUID!
        resources: [Resource!]! @hasMany(key: "ownerId")
      }

      type Resource @model {
        id: GUID!
        owner: Owner @belongsTo(key: "ownerId")
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("keeps the key nullable as its @belongsTo, when non-null inverses come first", () => {
    expect(tables).toContain('ownerId: guid("owner_id"),');
  });

  it("names the discriminator with the configured suffix", () => {
    expect(tables).toContain('ownerKind: text("owner_kind").$type<"invoices" | "paymentOrders">()');
  });
});

describe("unions of every interface and union", () => {
  let tables: string;

  beforeAll(() => {
    const output = createTransformer({
      relay: true,
      dataSources: {
        db: { type: "dsqlbase", default: true },
        integrations: { type: "service" },
      },
      plugins: [dsqlbase()],
    }).transform(/* GraphQL */ `
      interface Timestamped {
        createdAt: DateTime!
      }

      union Media = Photo | Video
      union SearchHit = PhotoHit | VideoHit
      union Linked = Photo | Integration

      type Photo implements Timestamped @model {
        id: ID!
        caption: String!
        width: Int!
        createdAt: DateTime!
      }

      type Video implements Timestamped @model {
        id: ID!
        caption: String
        width: Float!
        createdAt: DateTime!
      }

      type Integration implements Timestamped @model @dataSource(name: integrations) {
        id: ID!
        createdAt: DateTime!
      }

      type PhotoHit {
        score: Float!
      }

      type VideoHit {
        score: Float!
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
  });

  it("emits a union no relation targets", () => {
    expect(tables).toContain('export const medias = union("medias", {');
  });

  it("shares a field NOT NULL only when every member's column is", () => {
    expect(tables).toMatch(/union\("medias", \{[^;]*caption: text\("caption"\)\s*[,}]/);
  });

  it("does not share a field the members store differently", () => {
    expect(tables).not.toMatch(/union\("medias", \{[^;]*width:/);
  });

  it("skips Node, and unions or interfaces with a member that is not a table of this source", () => {
    expect(tables).not.toMatch(/union\("nodes"/);
    expect(tables).not.toMatch(/union\("searchHits"/);
    expect(tables).not.toMatch(/union\("linkeds?"/);
    expect(tables).not.toMatch(/union\("timestampeds?"/);
  });
});

describe("polymorphic relations: errors", () => {
  it("rejects a union exported under a table's alias", () => {
    expect(() =>
      createTransformer({ plugins: [dsqlbase()] }).transform(/* GraphQL */ `
        union Items = Photo | Video

        type Item @model {
          id: ID!
        }

        type Photo @model {
          id: ID!
        }

        type Video @model {
          id: ID!
        }

        type Post @model {
          id: ID!
          item: Items @belongsTo
        }
      `)
    ).toThrow(/Items would be exported as "items", which is already a table's schema alias/);
  });
});

describe("column defaults", () => {
  let tables: string;
  let schema: string;
  let validators: string;

  beforeAll(() => {
    const output = createTransformer({
      plugins: [dsqlbase(), zodSchemaGeneratorPlugin()],
    }).transform(/* GraphQL */ `
      enum Status {
        ACTIVE
        ARCHIVED
      }

      interface Timestamped {
        createdAt: DateTime! @defaultNow
        updatedAt: DateTime! @defaultNow @default(onUpdate: "() => new Date().toISOString()")
      }

      type Product implements Timestamped @model {
        id: ID!
        name: String!
        status: Status! @default(value: "\\"ACTIVE\\"")
        archived: Boolean! @default(value: "false")
        token: UUID! @defaultRandom
        slug: String! @default(onCreate: "() => crypto.randomUUID()")
        touchedAt: DateTime @default(onUpdate: "() => new Date().toISOString()")
      }
    `);

    tables = output.files.find((file) => file.path === "dsqlbase/schema.ts")?.content ?? "";
    validators =
      output.files.find((file) => file.path === "zod/schema.validators.ts")?.content ?? "";
    schema = output.schema;
  });

  it("emits @default(value:) as .default() with the value as written", () => {
    expect(tables).toContain('status: statusEnum.column("status").notNull().default("ACTIVE")');
    expect(tables).toContain('archived: bool("archived").notNull().default(false)');
  });

  it("emits @defaultRandom and @defaultNow", () => {
    expect(tables).toContain('token: uuid("token").notNull().defaultRandom()');
    expect(tables).toContain(
      'createdAt: timestamp("created_at", { mode: "iso" }).notNull().defaultNow()'
    );
  });

  it("emits onCreate and onUpdate as hooks, and reaches fields an interface adds", () => {
    expect(tables).toContain('slug: text("slug").notNull().$onCreate(() => crypto.randomUUID())');
    expect(tables).toContain(
      'updatedAt: timestamp("updated_at", { mode: "iso" }).notNull().defaultNow().$onUpdate(() => new Date().toISOString())'
    );
  });

  it("makes the fields filled on create optional in the create input", () => {
    expect(schema).toMatch(
      /input CreateProductInput \{\s+id: ID\s+name: String!\s+status: Status\s+archived: Boolean\s+token: UUID\s+slug: String\s+touchedAt: DateTime\s+createdAt: DateTime\s+updatedAt: DateTime\s+\}/
    );
  });

  it("makes them optional in the Zod create schema, following the input", () => {
    expect(validators).toMatch(/CreateProductInputSchema = z\.object\(\{[^}]*name: z\.string\(\),/);
    expect(validators).toMatch(
      /CreateProductInputSchema = z\.object\(\{[^}]*archived: z\.boolean\(\)\.optional\(\),/
    );
  });

  it("keeps the fields non-null in the output and removes the directives", () => {
    expect(schema).toMatch(/type Product implements Timestamped \{[^}]*archived: Boolean!/);
    expect(schema).not.toMatch(/@default|@defaultNow|@defaultRandom|gqlbase_hasDefault/);
  });
});

describe("column defaults: errors", () => {
  const transform = (sdl: string) => createTransformer({ plugins: [dsqlbase()] }).transform(sdl);

  it("rejects @defaultNow on a column that is not a timestamp", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID!
          day: Date! @defaultNow
        }
      `)
    ).toThrow(/@defaultNow on day needs a timestamp column/);
  });

  it("rejects @defaultRandom on a column that is not a uuid", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID!
          code: String! @defaultRandom
        }
      `)
    ).toThrow(/@defaultRandom on code needs a uuid or guid column/);
  });

  it("rejects two database defaults", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID!
          at: DateTime! @defaultNow @default(value: "\\"2026-01-01T00:00:00Z\\"")
        }
      `)
    ).toThrow(/Event.at has more than one database default \(@defaultNow, @default\(value:\)\)/);
  });

  it("rejects @default without arguments", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID!
          name: String! @default
        }
      `)
    ).toThrow(/@default on Event.name sets nothing/);
  });

  it("rejects code that is not a TypeScript expression", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID!
          name: String! @default(onCreate: "() => {")
        }
      `)
    ).toThrow(/@default\(onCreate:\) on name is not a TypeScript expression/);
  });

  it("rejects defaults on a type that has no columns", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Meta {
          rows: Int! @default(value: "0")
        }

        type Event @model {
          id: ID!
          meta: Meta
        }
      `)
    ).toThrow(/Meta is not one, so Meta.rows has no column/);
  });

  it("rejects a default other than @defaultRandom on the primary key", () => {
    expect(() =>
      transform(/* GraphQL */ `
        type Event @model {
          id: ID! @default(onCreate: "() => crypto.randomUUID()")
        }
      `)
    ).toThrow(/Event.id is the primary key/);
  });
});
