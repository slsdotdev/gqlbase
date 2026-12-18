import ts from "typescript";
import { createPluginFactory, ITransformerContext } from "@gqlbase/core";
import { createFileHeaders } from "@gqlbase/shared/codegen";
import { ResolverTypesGeneratorBase } from "@gqlbase/core/plugins";
import {
  getAuthModeIdentityType,
  type MiddyAppSyncGraphQLPluginOptions,
} from "./MiddyAppSyncGraphQLPlugin.utils.js";

/**
 * Writes `appsync/middy-appsync.types.ts`: the types resolvers build their values with (see `ResolverTypesGeneratorBase`), and the
 * `Definition` of `@middy-appsync/graphql`.
 *
 * @example
 * ```ts
 * declare module "@middy-appsync/graphql" {
 *   interface Definition {
 *     Query: {
 *       getPost: { source: null; args: { id: Scalars["ID"]["input"] }; result: Maybe<Post> };
 *     };
 *     Post: {
 *       author: { source: Post$Source; args: Record<string, never>; result: Maybe<Author> };
 *     };
 *   }
 * }
 * ```
 */
export class MiddyAppSyncGraphQLPlugin extends ResolverTypesGeneratorBase {
  declare readonly options: MiddyAppSyncGraphQLPluginOptions;
  protected readonly typesLabel = "the AppSync resolver types";

  constructor(context: ITransformerContext, options: MiddyAppSyncGraphQLPluginOptions = {}) {
    super("MiddyAppSyncGraphQLPlugin", context, options);
  }

  private _createModuleDeclaration() {
    const statements = [
      ts.factory.createInterfaceDeclaration(
        /*modifiers*/ undefined,
        ts.factory.createIdentifier("Definition"),
        /*typeParameters*/ undefined,
        /*heritageClauses*/ undefined,
        this.definitions
      ),
    ];

    if (this.options.authorizationModes?.length) {
      const members = [];

      for (const mode of new Set(this.options.authorizationModes).values()) {
        const identityType = getAuthModeIdentityType(mode);

        if (identityType === null) {
          members.push(ts.factory.createLiteralTypeNode(ts.factory.createNull()));
          continue;
        }

        members.push(ts.factory.createTypeReferenceNode(identityType, undefined));
      }

      statements.push(
        ts.factory.createInterfaceDeclaration(
          undefined,
          ts.factory.createIdentifier("Authorization"),
          undefined,
          undefined,
          [
            ts.factory.createPropertySignature(
              undefined,
              ts.factory.createIdentifier("allow"),
              undefined,
              ts.factory.createUnionTypeNode(members)
            ),
          ]
        )
      );
    }

    return ts.factory.createModuleDeclaration(
      [ts.factory.createToken(ts.SyntaxKind.DeclareKeyword)],
      ts.factory.createStringLiteral("@middy-appsync/graphql"),
      ts.factory.createModuleBlock(statements)
    );
  }

  private _addAuthModeImports(nodes: ts.Node[]) {
    const specifiers: ts.ImportSpecifier[] = [];

    for (const mode of new Set(this.options.authorizationModes).values()) {
      const identityType = getAuthModeIdentityType(mode);

      if (identityType !== "null") {
        specifiers.push(
          ts.factory.createImportSpecifier(
            false,
            undefined,
            ts.factory.createIdentifier(identityType)
          )
        );
      }
    }

    if (specifiers.length) {
      nodes.push(
        ts.factory.createImportDeclaration(
          undefined,
          ts.factory.createImportClause(
            ts.SyntaxKind.TypeKeyword,
            undefined,
            ts.factory.createNamedImports(specifiers)
          ),
          ts.factory.createStringLiteral("aws-lambda"),
          undefined
        )
      );
    }
  }

  private _getContents() {
    const nodes: ts.Node[] = [...createFileHeaders()];

    if (this.options.authorizationModes?.length) {
      this._addAuthModeImports(nodes);
    }

    nodes.push(...this._createSharedStatements());
    nodes.push(this._createModuleDeclaration());

    return this._print("middy-appsync.types.ts", nodes);
  }

  public output() {
    const content = this._getContents();

    this.context.files.push({
      type: "ts",
      path: "appsync/middy-appsync.types.ts",
      filename: "middy-appsync.types.ts",
      content,
    });
    return {};
  }
}

export const middyAppSyncGraphQLPlugin = createPluginFactory(MiddyAppSyncGraphQLPlugin);
