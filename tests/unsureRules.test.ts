import test from "node:test";
import assert from "node:assert/strict";
import { closeLostNote, needsAction, needsChecking, unsureMessage, type UnsureSale } from "../src/lib/unsureRules.ts";

const at = "2026-12-24T10:00:00Z", t0 = Date.parse(at);
const s: UnsureSale = { ref: "r", tillId: "t1", orgId: "A", who: "Sam M", at, totalCents: 25000, takenCents: 5000 };
const money = (c: number) => `R${c / 100}`;

test("a dropped sale is checked on its own till, not while it may still be sending, and only until the answer is in", () => {
  assert.equal(needsChecking(s, "t1", t0 + 5_000), false);
  assert.equal(needsChecking(s, "t1", t0 + 61_000), true);
  assert.equal(needsChecking(s, "t2", t0 + 61_000), false);
  assert.equal(needsChecking({ ...s, outcome: "lost" }, "t1", t0 + 61_000), false);
});

test("a lost split sale says what to do with the cash or card already taken", () => {
  assert.match(unsureMessage({ ...s, outcome: "lost" }, money), /did not go through.*R50 in cash or card/);
  assert.doesNotMatch(unsureMessage({ ...s, outcome: "lost", takenCents: 0 }, money), /cash or card/);
  assert.match(unsureMessage({ ...s, outcome: "saved", saleNo: "S-1" }, money), /did go through \(S-1\)/);
});

test("a device stays the till that made the sale until it is found or a person has put it right", () => {
  assert.equal(needsAction(s, "t1"), true);
  assert.equal(needsAction({ ...s, outcome: "lost" }, "t1"), true);
  assert.equal(needsAction({ ...s, outcome: "saved" }, "t1"), false);
  assert.equal(needsAction(s, "t2"), false);
});

test("if the till was removed elsewhere, the note says where to look", () => {
  assert.match(unsureMessage(s, money, "t2"), /Look for it under Sales.*R50 in cash or card/);
});

test("closing a lost sale keeps the note only when cash or card was taken, and never touches other notes", () => {
  const other = { ...s, ref: "o" };
  assert.deepEqual(closeLostNote([s, other], "r"), [{ ...s, outcome: "lost" }, other]);
  assert.deepEqual(closeLostNote([{ ...s, takenCents: 0 }, other], "r"), [other]);
});
