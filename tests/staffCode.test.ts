import assert from "node:assert/strict";
import { test } from "node:test";
import { isStaffCode } from "../supabase/functions/_shared/staffCode.ts";

test("every staff ID the system hands out can reach the PIN check", () => {
  for (const code of ["GSBT01", "GSBT20", "GSBT100", "OWN01", "GS01", "GS-0001", "OWN-0012"]) assert.ok(isStaffCode(code), code);
});

test("junk is turned away", () => {
  for (const code of ["", "GSBT", "01", "gsbt01", "GSBT01 ", "GS BT01", "GSBT01'--", "GSBT_01", "A".repeat(20) + "01"]) assert.ok(!isStaffCode(code), code);
});
