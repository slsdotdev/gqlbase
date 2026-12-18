/**
 * `keepValue(name, scalar)`: a scalar named as the schema's that validates with a `graphql-scalars` scalar but keeps the wire value.
 * `graphql-scalars` parses dates to `Date` and URLs to `URL`, and serializes `DateTime` as a `Date` in UTC; every other gqlbase output
 * types these as the strings the client sent, so resolvers get those, and return them unchanged.
 */
export const YOGA_SCALARS_HELPER = `
const keepValue = (name: string, scalar: GraphQLScalarType): GraphQLScalarType =>
  new GraphQLScalarType({
    name,
    description: scalar.description,
    serialize: (value) => {
      const result = scalar.serialize(value);

      if (typeof value === "string" || typeof value === "number") {
        return value;
      }

      return result instanceof Date ? result.toISOString() : result;
    },
    parseValue: (value) => {
      scalar.parseValue(value);
      return value;
    },
    parseLiteral: (ast, variables) => {
      scalar.parseLiteral(ast, variables);
      return valueFromASTUntyped(ast, variables);
    },
  });
`;

/**
 * The types and builders of `yoga/resolvers.ts` that do not depend on the schema. Helpers hold `$`, so no schema type can clash with
 * them. `Context`, `Definition`, `AbstractTypes` and `abstractTypeNames` are printed before this.
 *
 * @param roots The root types the schema has, of `Query`, `Mutation` and `Subscription`: each gets a builder.
 */
export const createYogaResolversSource = (roots: string[]) => {
  const builders = roots
    .map(
      (root) => `
/**
 * Resolvers for \`${root}\` fields. Equivalent to \`object("${root}", fields)\`.
 */
export const ${root.toLowerCase()} = (fields: $TypeFields<"${root}">) => object("${root}", fields);
`
    )
    .join("");

  return `
/**
 * A value or anything awaitable: graphql-js awaits any thenable, such as a query builder's.
 */
export type $MaybePromise<T> = T | PromiseLike<T>;

export type $FieldProps = { source: unknown; args: unknown; result: unknown };

/**
 * GraphQL's resolver signature, with the context declared by augmenting \`Context\`.
 */
export type $FieldResolver<TSource, TArgs, TResult> = (
  source: TSource,
  args: TArgs,
  context: Context,
  info: GraphQLResolveInfo
) => $MaybePromise<TResult>;

export type $FieldResolverOf<F extends $FieldProps> = $FieldResolver<F["source"], F["args"], F["result"]>;

/**
 * A field's resolver: a bare function, or \`{ resolve }\`.
 */
export type $FieldEntry<F extends $FieldProps> = $FieldResolverOf<F> | { resolve: $FieldResolverOf<F> };

/**
 * A subscription field: \`subscribe\` returns the event stream. Without \`resolve\`, each event is \`{ [field]: result }\`; with it,
 * \`resolve\` turns each event into the result.
 */
export type $SubscriptionEntry<F extends $FieldProps, K extends string> =
  | {
      subscribe: (
        source: F["source"],
        args: F["args"],
        context: Context,
        info: GraphQLResolveInfo
      ) => $MaybePromise<AsyncIterable<{ [P in K]: F["result"] }>>;
      resolve?: never;
    }
  | {
      subscribe: (
        source: F["source"],
        args: F["args"],
        context: Context,
        info: GraphQLResolveInfo
      ) => $MaybePromise<AsyncIterable<unknown>>;
      resolve: (
        payload: unknown,
        args: F["args"],
        context: Context,
        info: GraphQLResolveInfo
      ) => $MaybePromise<F["result"]>;
    };

/**
 * A union or interface: \`__resolveType\` names the member a value is. Without it, \`defineResolvers\` reads \`__typename\`.
 */
export type $AbstractFields<T extends keyof AbstractTypes> = {
  __resolveType?: (
    value: AbstractTypes[T]["source"],
    context: Context,
    info: GraphQLResolveInfo
  ) => $MaybePromise<AbstractTypes[T]["members"]>;
};

export type $TypeName = keyof Definition | keyof AbstractTypes;

export type $TypeFields<T extends $TypeName> = T extends keyof AbstractTypes
  ? $AbstractFields<T>
  : T extends keyof Definition
    ? T extends "Subscription"
      ? {
          [K in keyof Definition[T]]?: Definition[T][K] extends $FieldProps
            ? $SubscriptionEntry<Definition[T][K], K & string>
            : never;
        }
      : {
          [K in keyof Definition[T]]?: Definition[T][K] extends $FieldProps
            ? $FieldEntry<Definition[T][K]>
            : never;
        }
    : never;

export type $Resolvers = Record<string, object>;

/**
 * Resolvers for the fields of an object type, or \`__resolveType\` for a union or an interface. Returns a resolver map for
 * \`defineResolvers\`.
 *
 * @example
 * export const productResolvers = object("Product", {
 *   vendor: (source, args, context) => context.vendors.load(source.vendorId),
 * });
 */
export function object<T extends $TypeName>(typeName: T, fields: $TypeFields<T>): $Resolvers {
  return { [typeName]: fields };
}
${builders}
/**
 * Merges resolver maps with \`mergeResolvers\`, adds the scalars, and resolves each union and interface without \`__resolveType\` by
 * the value's \`__typename\`. Pass the result to \`createSchema({ typeDefs, resolvers })\`.
 */
export function defineResolvers(...parts: ($Resolvers | $Resolvers[])[]) {
  const merged = mergeResolvers([scalarResolvers, ...parts.flat()]) as Record<string, Record<string, unknown>>;

  for (const name of abstractTypeNames) {
    const resolvers = (merged[name] ??= {});

    resolvers.__resolveType ??= (value: { __typename?: string }) => value.__typename;
  }

  return merged as ReturnType<typeof mergeResolvers<unknown, Context>>;
}
`;
};
