// Who may see and send the offline sales waiting on a device. One device can move between tills, shops, even businesses.
export interface Origin { tillId: string; shopId?: string; orgId?: string; staffId: string }
export interface Me { id: string; organisation_id: string }

/**
 * Only the business that made a waiting sale may see it, send it or remove it. A sale from before 24 Dec 2026 doesn't say
 * its business: only the person who made it counts as sure, until identifyOrigins has looked its till up on the server.
 */
export const ownSale = (o: Origin, me: Me) => (o.orgId ? o.orgId === me.organisation_id : o.staffId === me.id);

/** Sales a manager can send from this till: its own, and ones left behind by an earlier till of the same shop on this device. */
export const sendableHere = (o: Origin, till: { tillId: string; shopId: string }) =>
  o.tillId === till.tillId || (!!o.shopId && o.shopId === till.shopId);

/** Fills in the business and shop of older sales from the tills the server returned. The business comes from the till itself, never from who is signed in. */
export const stampOrigins = <T extends Origin>(list: T[], tills: { id: string; shopId: string; orgId: string }[]): T[] =>
  list.map((o) => {
    const t = o.orgId ? undefined : tills.find((x) => x.id === o.tillId);
    return t ? { ...o, orgId: t.orgId, shopId: t.shopId } : o;
  });
