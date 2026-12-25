/**
 * One cell of a CSV file. Text that a spreadsheet would run as a formula (a name like "=HYPERLINK(…)") gets a leading
 * apostrophe, so it opens as plain text. Plain negative numbers stay numbers.
 */
export function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
