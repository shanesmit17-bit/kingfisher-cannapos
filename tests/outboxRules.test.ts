import assert from "node:assert/strict";
import { test } from "node:test";
import { ownSale, sendableHere } from "../src/lib/outboxRules.ts";

const managerA = { id: "ma", organisation_id: "A" };
const managerB = { id: "mb", organisation_id: "B" };
const legacy = { tillId: "a1", staffId: "budA" };

test("a manager of another business never sees a waiting sale, even signed in on the till that made it", () => {
  assert.equal(ownSale(legacy, managerB), false);
  assert.equal(ownSale({ ...legacy, orgId: "A", shopId: "s1" }, managerB), false);
});

test("an older sale shows for its own business once its till is looked up, and always for the person who made it", () => {
  assert.equal(ownSale(legacy, managerA), false);
  assert.equal(ownSale({ ...legacy, orgId: "A", shopId: "s1" }, managerA), true);
  assert.equal(ownSale(legacy, { id: "budA", organisation_id: "A" }), true);
});

test("a sale can only be sent from its own till or another till of the same shop", () => {
  const till = { tillId: "a2", shopId: "s1" };
  assert.equal(sendableHere(legacy, till), false);
  assert.equal(sendableHere({ ...legacy, shopId: "s1" }, till), true);
  assert.equal(sendableHere({ ...legacy, shopId: "s2" }, till), false);
  assert.equal(sendableHere(legacy, { tillId: "a1", shopId: "s1" }), true);
});
