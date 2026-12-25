export interface UnsureSale {
  ref: string; tillId: string; orgId: string; who: string; at: string; totalCents: number;
  /** Cash and card taken next to the account or points part. */
  takenCents: number;
  outcome?: "saved" | "lost"; saleNo?: string;
}

/** Leaves a sale alone while its first try may simply still be on its way (perhaps from another tab). */
const STILL_SENDING_MS = 60_000;
export const needsChecking = (s: UnsureSale, tillId: string, now: number) =>
  s.tillId === tillId && !s.outcome && now - Date.parse(s.at) >= STILL_SENDING_MS;

/** Still something to find out or put right, so the device has to stay the till that made it. */
export const needsAction = (s: { tillId: string; outcome?: string }, tillId: string) => s.tillId === tillId && s.outcome !== "saved";

export const closeLostNote = (list: UnsureSale[], ref: string): UnsureSale[] =>
  list.flatMap((x) => (x.ref !== ref ? [x] : x.takenCents > 0 ? [{ ...x, outcome: "lost" as const }] : []));

/** What a person has to know about a sale whose cart is gone. */
export function unsureMessage(s: UnsureSale, money: (cents: number) => string, tillId = s.tillId): string {
  const sale = `${money(s.totalCents)} for ${s.who}`;
  if (s.outcome === "saved") return `The sale of ${sale} whose connection dropped did go through (${s.saleNo}). Don't ring it up again.`;
  if (s.outcome === "lost") return `The sale of ${sale} whose connection dropped did not go through, and never will. If the goods left the shop, ring it up again.${s.takenCents > 0 ? ` ${money(s.takenCents)} in cash or card was part of it: count that towards the new sale, or give it back.` : ""}`;
  if (s.tillId !== tillId) return `The connection dropped during the sale of ${sale} on ${new Date(s.at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}, on a till this device no longer is. Look for it under Sales. If it isn't there and the goods left the shop, ring it up again.${s.takenCents > 0 ? ` ${money(s.takenCents)} in cash or card was part of it.` : ""}`;
  return `We don't know yet if the sale of ${sale} went through. The till checks as soon as it's online. Don't ring it up again before then.`;
}
