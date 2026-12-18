import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSchema, createYoga, type YogaServerInstance } from "graphql-yoga";
import type { ExecutionResult } from "graphql";
import { dsql, migrate } from "../src/lib/dsql";
import { resolvers } from "../src/yoga/resolvers";
import type { Context } from "../generated/yoga/resolvers";

/**
 * The example API served by graphql-yoga instead of AppSync: the generated client schema, and the
 * resolvers in src/yoga written with the generated builders.
 */

const typeDefs = readFileSync(new URL("../generated/schema.graphql", import.meta.url), "utf8");

const CREATE_CATEGORY = /* GraphQL */ `
  mutation Create($input: CreateCategoryInput!) {
    createCategory(input: $input) {
      name
      iconUrl
    }
  }
`;

const GET_CATEGORY = /* GraphQL */ `
  query Get($id: ID!) {
    getCategory(id: $id) {
      name
      parent {
        name
      }
    }
  }
`;

const NODE = /* GraphQL */ `
  query Node($id: ID!) {
    node(id: $id) {
      __typename
      ... on Category {
        name
      }
    }
  }
`;

const INVENTORY_ALERT = /* GraphQL */ `
  subscription Alert($vendorId: UUID!) {
    inventoryAlert(vendorId: $vendorId) {
      __typename
      ... on InventoryLowStockEvent {
        productId
        occurredAt
        quantityAvailable
      }
    }
  }
`;

const timestamps = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };

describe("graphql-yoga", () => {
  let yoga: YogaServerInstance<Record<never, never>, Context>;
  let resolvedTypes: string[];
  let parentId: string;
  let childId: string;

  beforeAll(async () => {
    await migrate();

    yoga = createYoga({
      schema: createSchema({ typeDefs, resolvers }),
      logging: false,
      maskedErrors: false,
      context: (): Context => ({ db: dsql, resolvedTypes }),
    });

    const parent = await dsql.categories.create({
      data: { name: "Pantry", slug: `pantry-${randomUUID()}`, sortOrder: 1, ...timestamps },
      return: true as const,
    });

    if (!parent) {
      throw new Error("The parent category was not created.");
    }

    const child = await dsql.categories.create({
      data: {
        name: "Honey",
        slug: `honey-${randomUUID()}`,
        sortOrder: 2,
        parentId: parent.id,
        ...timestamps,
      },
      return: true as const,
    });

    if (!child) {
      throw new Error("The child category was not created.");
    }

    parentId = parent.id;
    childId = child.id;
  });

  beforeEach(() => {
    resolvedTypes = [];
  });

  it("creates a record through a mutation, with a scalar argument kept as the client sent it", async () => {
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: CREATE_CATEGORY,
        variables: {
          input: {
            name: "Jams",
            slug: `jams-${randomUUID()}`,
            sortOrder: 3,
            iconUrl: "HTTPS://Example.COM/Icons/Jam.png",
          },
        },
      }),
    });
    const result = (await response.json()) as ExecutionResult;

    expect(result.errors).toBeUndefined();
    // A parsed URL would come back normalized, as https://example.com/Icons/Jam.png.
    expect(result.data).toEqual({
      createCategory: { name: "Jams", iconUrl: "HTTPS://Example.COM/Icons/Jam.png" },
    });
  });

  it("rejects a malformed scalar before the resolver runs", async () => {
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: CREATE_CATEGORY,
        variables: {
          input: { name: "Bad", slug: `bad-${randomUUID()}`, sortOrder: 4, iconUrl: "not a url" },
        },
      }),
    });
    const result = (await response.json()) as ExecutionResult;

    expect(result.data).toBeUndefined();
    expect(result.errors?.[0]?.message).toMatch(/\$input.*iconUrl/);
  });

  it("reads the database from the context, and resolves a relation from the stored parent row", async () => {
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: GET_CATEGORY, variables: { id: childId } }),
    });
    const result = (await response.json()) as ExecutionResult;

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ getCategory: { name: "Honey", parent: { name: "Pantry" } } });
  });

  it("resolves an interface with its own __resolveType", async () => {
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: NODE, variables: { id: parentId } }),
    });
    const result = (await response.json()) as ExecutionResult;

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ node: { __typename: "Category", name: "Pantry" } });
    expect(resolvedTypes).toEqual(["Category"]);
  });

  it("streams subscription events, resolving a union without __resolveType by __typename", async () => {
    const vendorId = randomUUID();
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ query: INVENTORY_ALERT, variables: { vendorId } }),
    });
    const reader = response.body?.getReader();

    if (!reader) {
      throw new Error("The subscription returned no stream.");
    }

    const decoder = new TextDecoder();
    let stream = "";

    while (!/^data: /m.test(stream)) {
      const chunk = await reader.read();

      if (chunk.done) {
        break;
      }

      stream += decoder.decode(chunk.value);
    }

    await reader.cancel();

    const event = JSON.parse(stream.match(/^data: (.*)$/m)?.[1] ?? "{}") as ExecutionResult;

    expect(event.errors).toBeUndefined();
    // The DateTime is returned as the resolver gave it, offset included.
    expect(event.data).toEqual({
      inventoryAlert: {
        __typename: "InventoryLowStockEvent",
        productId: vendorId,
        occurredAt: "2026-12-18T10:00:00+02:00",
        quantityAvailable: 2,
      },
    });
  });

  it("rejects a malformed scalar argument of a subscription", async () => {
    const response = await yoga.fetch("http://yoga/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({ query: INVENTORY_ALERT, variables: { vendorId: "not-a-uuid" } }),
    });
    const stream = await response.text();
    const event = JSON.parse(stream.match(/^data: (.*)$/m)?.[1] ?? "{}") as ExecutionResult;

    expect(event.data).toBeUndefined();
    expect(event.errors?.[0]?.message).toMatch(/\$vendorId/);
  });
});
