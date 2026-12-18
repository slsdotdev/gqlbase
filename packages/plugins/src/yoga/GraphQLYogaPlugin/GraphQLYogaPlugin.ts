import ts from "typescript";
import { createPluginFactory, ITransformerContext } from "@gqlbase/core";
import {
  InterfaceNode,
  isInterfaceNode,
  isObjectNode,
  isScalarNode,
  isUnionNode,
  UnionNode,
} from "@gqlbase/core/definition";
import {
  collectPublicDefinitions,
  isBaseScalar,
  ResolverTypesGeneratorBase,
} from "@gqlbase/core/plugins";
import { createFileHeaders } from "@gqlbase/shared/codegen";
import { TransformerPluginExecutionError } from "@gqlbase/shared/errors";
import { createYogaResolversSource, YOGA_SCALARS_HELPER } from "./GraphQLYogaPlugin.source.js";
import {
  BASE_SCALAR_RESOLVERS,
  isIdentifier,
  YOGA_RESERVED_NAMES,
  type GraphQLYogaPluginOptions,
} from "./GraphQLYogaPlugin.utils.js";

const ROOT_TYPES = ["Query", "Mutation", "Subscription"];

/**
 * Writes the resolver helpers for graphql-yoga:
 * - `yoga/resolvers.ts`: the API types (see `ResolverTypesGeneratorBase`), `Definition`, `AbstractTypes`, an empty `Context` to
 *   augment, and the builders `object`, `query`, `mutation`, `subscription` and `defineResolvers`;
 * - `yoga/scalars.ts`: `scalarResolvers`, which validate with `graphql-scalars` and keep the wire value.
 *
 * Both are runtime code: they import `graphql`, `graphql-scalars` and `@graphql-tools/merge`, which the project installs.
 *
 * @example
 * ```ts
 * declare module "./generated/yoga/resolvers.js" {
 *   interface Context { db: Db }
 * }
 *
 * export const productQueries = query({
 *   getProduct: (source, args, context) => context.db.products.findOne(args.id),
 * });
 *
 * const schema = createSchema({ typeDefs, resolvers: defineResolvers(productQueries) });
 * ```
 */
export class GraphQLYogaPlugin extends ResolverTypesGeneratorBase {
  declare readonly options: GraphQLYogaPluginOptions;
  protected readonly typesLabel = "the yoga resolver types";
  /**
   * `__resolveType` names the member of a union or an interface, so its values need not carry `__typename`.
   */
  protected requireAbstractTypename = false;

  constructor(context: ITransformerContext, options: GraphQLYogaPluginOptions = {}) {
    super("GraphQLYogaPlugin", context, options);

    for (const [scalar, resolver] of Object.entries(options.scalars ?? {})) {
      if (!isIdentifier(resolver)) {
        throw new TransformerPluginExecutionError(
          this.name,
          `scalars.${scalar} must name a graphql-scalars export, such as "CurrencyResolver", but is "${resolver}".`
        );
      }
    }
  }

  protected _getReservedNames() {
    return [...super._getReservedNames(), ...YOGA_RESERVED_NAMES];
  }

  private _getPublicDefinitions() {
    this.publicDefinitions ??= collectPublicDefinitions(this.context);
    return this.publicDefinitions;
  }

  /**
   * The unions, and the interfaces public types implement, with the names their values may take.
   */
  private _getAbstractTypes() {
    const types: { node: UnionNode | InterfaceNode; members: string[] }[] = [];

    for (const node of this._getPublicTypes()) {
      if (!isUnionNode(node) && !isInterfaceNode(node)) {
        continue;
      }

      const members = this._getAbstractMembers(node);

      if (members.length) {
        types.push({ node, members });
      }
    }

    return types;
  }

  private _getRoots() {
    const definitions = this._getPublicDefinitions();

    return ROOT_TYPES.filter((name) => {
      const node = this.context.document.getNode(name);
      return definitions.has(name) && node && isObjectNode(node);
    });
  }

  private _createContextDeclaration() {
    const declaration = ts.factory.createInterfaceDeclaration(
      [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      "Context",
      undefined,
      undefined,
      []
    );

    ts.addSyntheticLeadingComment(
      declaration,
      ts.SyntaxKind.MultiLineCommentTrivia,
      `*
 * The context every resolver receives. Declare its members by augmenting this module:
 *
 * declare module "./generated/yoga/resolvers.js" {
 *   interface Context { db: Db }
 * }
 `,
      true
    );

    return declaration;
  }

  private _createAbstractTypesDeclaration(
    abstractTypes: { node: UnionNode | InterfaceNode; members: string[] }[]
  ) {
    return ts.factory.createInterfaceDeclaration(
      [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      "AbstractTypes",
      undefined,
      undefined,
      abstractTypes.map(({ node, members }) =>
        ts.factory.createPropertySignature(
          undefined,
          node.name,
          undefined,
          ts.factory.createTypeLiteralNode([
            ts.factory.createPropertySignature(
              undefined,
              "source",
              undefined,
              ts.factory.createTypeReferenceNode(node.name)
            ),
            ts.factory.createPropertySignature(
              undefined,
              "members",
              undefined,
              this._createLiteralUnion(members)
            ),
          ])
        )
      )
    );
  }

  private _createAbstractTypeNames(
    abstractTypes: { node: UnionNode | InterfaceNode; members: string[] }[]
  ) {
    return ts.factory.createVariableStatement(
      undefined,
      ts.factory.createVariableDeclarationList(
        [
          ts.factory.createVariableDeclaration(
            "abstractTypeNames",
            undefined,
            undefined,
            ts.factory.createArrayLiteralExpression(
              abstractTypes.map(({ node }) => ts.factory.createStringLiteral(node.name))
            )
          ),
        ],
        ts.NodeFlags.Const
      )
    );
  }

  private _createRuntimeImports() {
    return [
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          ts.SyntaxKind.TypeKeyword,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              undefined,
              ts.factory.createIdentifier("GraphQLResolveInfo")
            ),
          ])
        ),
        ts.factory.createStringLiteral("graphql")
      ),
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          undefined,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              undefined,
              ts.factory.createIdentifier("mergeResolvers")
            ),
          ])
        ),
        ts.factory.createStringLiteral("@graphql-tools/merge")
      ),
      ts.factory.createImportDeclaration(
        undefined,
        ts.factory.createImportClause(
          undefined,
          undefined,
          ts.factory.createNamedImports([
            ts.factory.createImportSpecifier(
              false,
              undefined,
              ts.factory.createIdentifier("scalarResolvers")
            ),
          ])
        ),
        ts.factory.createStringLiteral("./scalars.js")
      ),
    ];
  }

  private _getResolversContents() {
    const abstractTypes = this._getAbstractTypes();

    const nodes: ts.Node[] = [
      ...createFileHeaders(),
      ...this._createRuntimeImports(),
      ...this._createSharedStatements(),
      this._createContextDeclaration(),
      ts.factory.createInterfaceDeclaration(
        [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
        "Definition",
        undefined,
        undefined,
        this.definitions
      ),
      this._createAbstractTypesDeclaration(abstractTypes),
      this._createAbstractTypeNames(abstractTypes),
    ];

    return this._print("resolvers.ts", nodes) + "\n" + createYogaResolversSource(this._getRoots());
  }

  /**
   * The `graphql-scalars` export for each scalar of the public schema: `scalars` first, then the built-in map. A custom scalar with
   * neither has no implementation.
   */
  private _getScalarResolvers() {
    const resolvers = new Map<string, string>();
    const definitions = this._getPublicDefinitions();

    for (const name of definitions) {
      const node = this.context.document.getNode(name);

      if (!node || !isScalarNode(node)) {
        continue;
      }

      const resolver =
        this.options.scalars?.[name] ??
        (isBaseScalar(name) ? BASE_SCALAR_RESOLVERS[name] : undefined);

      if (resolver === null) {
        continue;
      }

      if (resolver === undefined) {
        this.context.logger.warn(
          `${this.name}: scalar ${name} has no graphql-scalars mapping, so its values pass through unvalidated. Map it with scalars: { ${name}: "<Export>Resolver" }.`
        );
        continue;
      }

      resolvers.set(name, resolver);
    }

    return resolvers;
  }

  private _getScalarsContents() {
    const resolvers = this._getScalarResolvers();
    const headers = this._print("scalars.ts", createFileHeaders());

    if (!resolvers.size) {
      return `${headers}\nexport const scalarResolvers = {};\n`;
    }

    const exports = Array.from(new Set(resolvers.values())).sort();
    const entries = Array.from(resolvers)
      .map(([name, resolver]) => `  ${name}: keepValue("${name}", ${resolver}),`)
      .join("\n");

    return `${headers}
import { GraphQLScalarType, valueFromASTUntyped } from "graphql";
import { ${exports.join(", ")} } from "graphql-scalars";
${YOGA_SCALARS_HELPER}
/**
 * The scalars of the schema, validated by graphql-scalars. Resolvers receive and return the wire value.
 */
export const scalarResolvers = {
${entries}
};
`;
  }

  public output() {
    this.context.files.push(
      {
        type: "ts",
        path: "yoga/resolvers.ts",
        filename: "resolvers.ts",
        content: this._getResolversContents(),
      },
      {
        type: "ts",
        path: "yoga/scalars.ts",
        filename: "scalars.ts",
        content: this._getScalarsContents(),
      }
    );

    return {};
  }
}

export const graphQLYogaPlugin = createPluginFactory(GraphQLYogaPlugin);
