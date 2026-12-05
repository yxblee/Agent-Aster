export type PrincipalLike = {
  authenticator?: string;
  issuer?: string;
  principalId?: string;
  principalType?: string;
  attributes?: Record<string, unknown>;
} | null | undefined;

export function resolveTenant(
  auth: PrincipalLike,
  ownerIdentities = process.env.OWNER_IDENTITIES ?? "",
): string | null {
  if (!auth?.authenticator || !auth.principalId) return null;
  if (auth.authenticator === "local-dev" && auth.principalId === "local-dev") return "owner";

  const key = `${auth.authenticator}:${auth.principalId}`;
  const owners = ownerIdentities.split(",").map((entry) => entry.trim()).filter(Boolean);
  if (owners.includes(key)) return "owner";

  const issuer = typeof auth.issuer === "string" ? auth.issuer : "";
  const attributes = auth.attributes ?? {};
  const isVercel =
    auth.authenticator === "oidc" &&
    (issuer.includes("vercel") || "project_id" in attributes || "owner_id" in attributes);
  if (isVercel) return "owner";

  if (auth.principalType === "user") return key;
  return null;
}

export function tenantFromCtx(ctx: { session?: { auth?: { current?: PrincipalLike } } }): string {
  const tenant = resolveTenant(ctx.session?.auth?.current);
  if (!tenant) throw new Error("No personal tenant for this caller");
  return tenant;
}
