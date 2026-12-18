import { TransformerPluginExecutionError } from "@gqlbase/shared/errors";
import { type ResolverTypesOptions } from "@gqlbase/core/plugins";

export type AppSyncAuthorizationMode = "cognito" | "iam" | "oidc" | "apiKey" | "lambda";

export interface MiddyAppSyncGraphQLPluginOptions extends ResolverTypesOptions {
  /**
   * Allowed authorization modes for your AppSync GraphQL API.
   * It will narrow down the identity types in the generated definition.
   */
  authorizationModes?: AppSyncAuthorizationMode[];
}

/**
 * `@computed` is shared by every resolver types plugin; these names are kept for existing imports.
 */
export { ResolverDirective as MiddyAppSyncDirective, isComputed } from "@gqlbase/core/plugins";

export const getAuthModeIdentityType = (mode: AppSyncAuthorizationMode): string => {
  switch (mode) {
    case "cognito":
      return "AppSyncIdentityCognito";
    case "iam":
      return "AppSyncIdentityIAM";
    case "oidc":
      return "AppSyncIdentityOIDC";
    case "lambda":
      return "AppSyncIdentityLambda";
    case "apiKey":
      return "null"; // API Key auth doesn't have an identity object
    default:
      throw new TransformerPluginExecutionError(
        "MiddyAppSyncGraphQLPlugin",
        `Unsupported authorization mode: ${mode}`
      );
  }
};
