import assert from "node:assert/strict";
import { test } from "node:test";
import { lineCents, qtyCents, refundCents } from "../src/lib/checkout.ts";

test("half cents round up, like the server", () => {
  assert.equal(qtyCents(0.29, 750), 218); // 217.5: plain decimals make this 217
  assert.equal(qtyCents(1.15, 350), 403); // 402.5
  assert.equal(lineCents({ qty: 3.5, priceCents: 12000 }), 42000);
});

test("every weight and price matches exact whole-number maths", () => {
  for (let hundredths = 1; hundredths <= 3000; hundredths += 7) {
    for (let price = 5; price <= 20000; price += 35) {
      const exact = Number((BigInt(hundredths) * BigInt(price) + 50n) / 100n);
      assert.equal(qtyCents(hundredths / 100, price), exact, `${hundredths / 100} x ${price}`);
    }
  }
});

test("refunding a line bit by bit gives back exactly what was paid", () => {
  const l = { qty: 3, refunded_qty: 0, line_cents: 1000 };
  const parts = [0, 1, 2].map((done) => refundCents({ ...l, refunded_qty: done }, 1));
  assert.deepEqual(parts, [333, 334, 333]);
  assert.equal(refundCents(l, 3), 1000);
});
