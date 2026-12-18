import { type BaseScalarName, type ResolverTypesOptions } from "@gqlbase/core/plugins";

export interface GraphQLYogaPluginOptions extends ResolverTypesOptions {
  /**
   * Maps a scalar to the name of a `graphql-scalars` export, for custom scalars or to override a built-in's:
   * `{ Currency: "CurrencyResolver" }`. A custom scalar without a mapping gets no implementation: graphql-js passes its values through.
   */
  scalars?: Record<string, string>;
}

/**
 * The `graphql-scalars` export that validates each built-in scalar. The generated scalar keeps the wire value (see
 * `YOGA_SCALARS_HELPER`), so the formats must agree with the other outputs: `Time` is `LocalTime`, which takes `HH:mm[:ss[.SSS]]` without
 * an offset, as Zod's `z.iso.time()` does. `GUID` is printed as `ID`, so it needs none.
 */
export const BASE_SCALAR_RESOLVERS: Record<BaseScalarName, string | null> = {
  DateTime: "DateTimeResolver",
  Date: "DateResolver",
  Time: "LocalTimeResolver",
  Timestamp: "TimestampResolver",
  SafeInt: "SafeIntResolver",
  UUID: "UUIDResolver",
  GUID: null,
  URL: "URLResolver",
  EmailAddress: "EmailAddressResolver",
  PhoneNumber: "PhoneNumberResolver",
  IPAddress: "IPResolver",
  JSON: "JSONObjectResolver",
};

/**
 * Names `yoga/resolvers.ts` declares besides the API types, which no schema type may take. Its other helpers hold `$`, which no GraphQL
 * name can.
 */
export const YOGA_RESERVED_NAMES = ["Context", "Definition", "AbstractTypes"];

export const isIdentifier = (value: string) => /^[A-Za-z_$][\w$]*$/.test(value);
