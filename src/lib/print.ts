// Prints the page's A4 document (#print-po: purchase order or tab statement) and nothing else.
export function printDoc() {
  document.body.classList.add("print-doc");
  const done = () => { document.body.classList.remove("print-doc"); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  setTimeout(() => window.print(), 50);
}
