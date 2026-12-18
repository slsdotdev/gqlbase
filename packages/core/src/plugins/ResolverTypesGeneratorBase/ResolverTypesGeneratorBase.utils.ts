import { type ITransformerContext } from "../../context/ITransformerContext.js";
import { DirectiveDefinitionNode, type FieldNode } from "../../definition/index.js";

export enum ResolverDirective {
  COMPUTED = "computed",
}

export interface ResolverTypesOptions {
  /**
   * Which fields get a resolver typing in `Definition`:
   * - `"declared"`: fields that have their own resolver: operation fields, relation fields and `@computed` fields;
   * - `"all"`: every public field.
   *
   * A typing only lets a resolver be written. The fields a parent's resolver may leave out are the same in both modes.
   * @default "declared"
   */
  resolvers?: "declared" | "all";
}

/**
 * A `@computed` field has its own resolver, so the parent's resolver may leave it out.
 */
export const isComputed = (field: FieldNode) => field.hasDirective(ResolverDirective.COMPUTED);

/**
 * Declares `@computed` once, whichever resolver types plugin runs first.
 */
export const registerComputedDirective = (context: ITransformerContext) => {
  if (context.base.hasNode(ResolverDirective.COMPUTED)) {
    return;
  }

  context.base.addNode(
    DirectiveDefinitionNode.create(ResolverDirective.COMPUTED, undefined, ["FIELD_DEFINITION"])
  );
};
