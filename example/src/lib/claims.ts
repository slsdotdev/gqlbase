import { Unauthorized } from "@middy-appsync/graphql";
import { isCognito } from "@middy-appsync/graphql/utils";
import type { AppSyncIdentity } from "aws-lambda";
import { dsql } from "./dsql";

// The tenancy claims of the caller, read from the Cognito token. A client derived with them renders them wherever the
// generated row policies and claim columns read `sql.claim(...)`: every insert fills them, and every read and write is
// filtered by them, nested joins included.

export const userClaims = (identity: AppSyncIdentity) => {
  if (!isCognito(identity)) {
    throw new Unauthorized();
  }

  return { userId: identity.sub };
};

export const vendorClaims = (identity: AppSyncIdentity) => {
  const vendorId: unknown = isCognito(identity) ? identity.claims["custom:vendor_id"] : undefined;

  if (typeof vendorId !== "string") {
    throw new Unauthorized();
  }

  return { vendorId };
};

/** A client scoped to the calling user, for the `user` scope. */
export const userDb = (identity: AppSyncIdentity) => dsql.$withClaims(userClaims(identity));

/** A client scoped to the caller's vendor, for the `vendor` scope. */
export const vendorDb = (identity: AppSyncIdentity) => dsql.$withClaims(vendorClaims(identity));

/**
 * A client with every claim the caller has, for a lookup whose table is known only at runtime: none for a caller without
 * a Cognito identity. A claim the caller lacks renders as NULL, so a table that needs it shows no rows and refuses
 * inserts.
 */
export const callerDb = (identity: AppSyncIdentity | null) => {
  if (!identity || !isCognito(identity)) {
    return dsql;
  }

  const vendorId: unknown = identity.claims["custom:vendor_id"];

  return typeof vendorId === "string"
    ? dsql.$withClaims({ userId: identity.sub, vendorId })
    : dsql.$withClaims({ userId: identity.sub });
};
