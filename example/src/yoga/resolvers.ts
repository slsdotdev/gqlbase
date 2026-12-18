import "./context";
import { validate } from "../lib/validation";
import { CreateCategoryInputSchema } from "../../generated/zod/schema.validators";
import {
  defineResolvers,
  mutation,
  object,
  query,
  subscription,
  type Context,
  type Node,
} from "../../generated/yoga/resolvers";

// The same API as the AppSync resolvers in ../resolvers, written for graphql-yoga: GraphQL's
// (source, args, context, info) signature, with the database client on the augmented context.

const categoryQueries = query({
  getCategory: (_source, args, context) =>
    context.db.categories.findOne({ where: { id: args.id } }),

  // The id names its table. The row's meta says which member of Node it is.
  node: async (_source, args, context) => {
    const row = await context.db.$findByGlobalId(args.id);

    // importJobs is a table, but ImportJob is not in the public schema: node must not reach it.
    return row as Node;
  },
});

// iconUrl reaches the resolver as the string the client sent: the URL scalar validates it but does
// not parse it into a URL object, so the Zod schema and the text column see the same string.
const categoryMutations = mutation({
  createCategory: (_source, args, context) =>
    context.db.categories.create({
      data: validate(CreateCategoryInputSchema, args.input),
      return: true as const,
    }),
});

// The parent is what getCategory returned: the stored row, so the hidden key parentId is there.
const categoryFields = object("Category", {
  parent: (source, _args, context) =>
    source.parentId ? context.db.categories.findOne({ where: { id: source.parentId } }) : null,
});

type NodeRow = Exclude<
  NonNullable<Awaited<ReturnType<Context["db"]["$findByGlobalId"]>>>,
  { __type: "importJobs" }
>;

// node returns the stored row as it is, without __typename: the row names its type in __meta, so
// Node resolves its member itself. LiveEvent has no __resolveType: defineResolvers reads __typename.
const nodeType = object("Node", {
  __resolveType: (value, context) => {
    const typename = (value as NodeRow).__meta.__typename;

    context.resolvedTypes.push(typename);
    return typename;
  },
});

// Without resolve, each event is { [field]: result }.
const inventorySubscriptions = subscription({
  inventoryAlert: {
    subscribe: async function* (_source, args) {
      yield {
        inventoryAlert: {
          __typename: "InventoryLowStockEvent" as const,
          eventId: "6f1d2c3a-1b2c-4d5e-8f90-123456789abc",
          occurredAt: "2026-12-18T10:00:00+02:00",
          actorType: "SYSTEM" as const,
          variantId: "0b8f7a2e-3c4d-4e5f-9a0b-1c2d3e4f5a6b",
          productId: args.vendorId,
          productName: "Honey",
          variantName: "500g",
          quantityAvailable: 2,
          lowStockThreshold: 5,
        },
      };
    },
  },
});

export const resolvers = defineResolvers(
  categoryQueries,
  categoryMutations,
  categoryFields,
  nodeType,
  inventorySubscriptions
);
