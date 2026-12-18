/**
 * Compile-time checks, run by `tsc` (`npm run typecheck`): the generated yoga builders accept only
 * the schema's fields, with GraphQL's resolver signature, the augmented context and the API types.
 * Each `@ts-expect-error` fails the typecheck if the line it marks starts to compile.
 */
import "../src/yoga/context";
import { object, query, subscription } from "../generated/yoga/resolvers";

export const unknownField = query({
  // @ts-expect-error: Query has no field getNothing.
  getNothing: () => null,
});

export const wrongResult = query({
  // @ts-expect-error: getCategory returns a Category, not a number.
  getCategory: () => 42,
});

export const missingContextMember = query({
  // @ts-expect-error: the augmented Context declares db and resolvedTypes only.
  getCategory: (_source, _args, context) => context.session.categories.findOne(),
});

export const wrongArgument = query({
  // @ts-expect-error: getCategory takes id, not slug.
  getCategory: (_source, { slug }) => slug,
});

export const fieldWithoutResolver = object("Category", {
  // @ts-expect-error: with resolvers: "declared", only relations and @computed fields of Category get a typing.
  name: () => "Honey",
});

export const notAMember = object("LiveEvent", {
  // @ts-expect-error: Category is not a member of LiveEvent.
  __resolveType: () => "Category",
});

export const wrongEventKey = subscription({
  // @ts-expect-error: without resolve, each event is { inventoryAlert: … }.
  inventoryAlert: {
    subscribe: async function* () {
      yield { platformEvents: null };
    },
  },
});
