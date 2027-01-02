/**
 * The tenant: whose data a piece of work may touch. A tenant is an account
 * (`accounts` in `schema-base.ts`), and every user works for one. The tenant comes
 * from who is signed in and never from what a browser or a model sends.
 *
 * The owner's tenant is the first one, `owner`, and its user is the super user. Everybody
 * else is a member of a tenant of their own.
 *
 * `tenant-storage.ts` opens what a tenant has. Nothing else has to know how tenants are
 * kept apart.
 */
import { OWNER_ACCOUNT } from "./schema-base"
import type { Viewer } from "./viewer"

/** Work that nobody in particular asked for, or that lost whose it is. It gets no data at all. */
export class NoTenantError extends Error {
  override readonly name = "NoTenantError"
}

/** A tenant's id is a part of the names of its documents, so it can hold no slash and no dot. */
const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * The tenant that somebody works for. Only the super user may leave it out: theirs has the id
 * that they have. Throws for anybody else, so that a lost tenant never reads or writes the
 * owner's data.
 */
export function tenantOf(viewer: Viewer): string {
  const { userId, role, accountId } = viewer
  const tenant = accountId ?? (role === "owner" ? userId : undefined)
  if (tenant === undefined)
    throw new NoTenantError("There is no tenant to work for.")
  if (!TENANT_ID.test(tenant))
    throw new NoTenantError("That is no tenant's id.")
  // The one id that a mistake elsewhere would turn into the owner's rights.
  const isOwner = role === "owner" && userId === OWNER_ACCOUNT
  if ((tenant === OWNER_ACCOUNT) !== isOwner)
    throw new NoTenantError("Only the super user works for the owner's tenant.")
  return tenant
}

/** Whether somebody may see what is the super user's alone: research, jobs, coding sessions and how the system does. */
export const isSuperUser = (viewer: Viewer): boolean =>
  tenantOf(viewer) === OWNER_ACCOUNT

/** Whether two people share their data. */
export const isSameTenant = (one: Viewer, other: Viewer): boolean =>
  tenantOf(one) === tenantOf(other)
