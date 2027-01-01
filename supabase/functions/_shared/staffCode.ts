// Staff IDs are the shop code (2 to 4 letters) plus a number of 2 or more digits, e.g. GSBT01. Owners get OWN01.
// The older style with a dash (GS-0001) is still accepted. This is only a shape check to turn away junk early;
// the database decides whether the staff ID, PIN and till are right.
export const isStaffCode = (code: string): boolean => /^[A-Z]{2,4}-?\d{2,10}$/.test(code);
