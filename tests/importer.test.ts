import assert from "node:assert/strict";
import { test } from "node:test";
import { guessMapping } from "../src/lib/importer.ts";

test("a batch or lot column is never taken for the barcode", () => {
  for (const kind of ["stock", "products"] as const)
    for (const h of ["Batch code", "Batch_Code", "Lot code", "BatchCode"])
      assert.equal(guessMapping(kind, ["Product name", "Quantity", h]).barcode, null, `${kind}: ${h}`);
});

test("real barcode columns are still found", () => {
  assert.equal(guessMapping("stock", ["Product name", "Batch code", "Item code"]).barcode, 2);
  assert.equal(guessMapping("stock", ["Product name", "Batch barcode"]).barcode, 1);
  assert.equal(guessMapping("products", ["Name", "Code"]).barcode, 1);
});
