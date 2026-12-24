import assert from "node:assert/strict";
import { test } from "node:test";
import { csvCell } from "../src/lib/csv.ts";

test("text that looks like a formula is made harmless", () => {
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvCell("-2+3"), "'-2+3");
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
});

test("normal values stay as they are", () => {
  assert.equal(csvCell("-12.50"), "-12.50");
  assert.equal(csvCell("Ann Bee"), "Ann Bee");
  assert.equal(csvCell("Papers, king size"), '"Papers, king size"');
});
