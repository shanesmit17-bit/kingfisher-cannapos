import { useHardware } from "../lib/hardware";
import { METHOD_LABEL, fmtTime, grams, randCents, type Receipt as R } from "../lib/checkout";
import { getSettings } from "../lib/settings";

// 80 mm till slip. Shown on screen as a preview; printed alone via #print-receipt.
export function ReceiptSlip({ r, copy = false }: { r: R; copy?: boolean }) {
  const refunded = r.refunds.reduce((s, x) => s + x.amount_cents, 0);
  const rates = [...new Set(r.lines.map((l) => Number(l.vat_rate)))];
  const st = getSettings();
  return (
    <div className="slip">
      {st.receipt_logo && <img className="slip-logo" src="/brand/kingfisher-logo-light.webp" alt="" />}
      {st.receipt_header && <div className="slip-center slip-note">{st.receipt_header}</div>}
      <div className="slip-center">
        <b>{r.business}</b>
        <div>{r.shop.name}</div>
        {r.shop.legal_name && r.shop.legal_name !== r.shop.name && <div>{r.shop.legal_name}</div>}
        {r.shop.address && <div>{r.shop.address}</div>}
        {r.shop.phone && <div>Tel {r.shop.phone}</div>}
        {r.shop.vat_number && <div>VAT no. {r.shop.vat_number}</div>}
        <div className="slip-title">{r.status === "voided" ? "VOIDED" : r.shop.vat_number ? "TAX INVOICE" : "SALES SLIP"}{copy ? " · COPY" : ""}</div>
        {r.offline && <div className="slip-title">OFFLINE SALE</div>}
      </div>
      <div className="slip-row"><span>Sale</span><span>{r.sale_no}</span></div>
      <div className="slip-row"><span>Date</span><span>{fmtTime(r.created_at, true, r.shop.timezone)}</span></div>
      <div className="slip-row"><span>Till</span><span>{r.till_name}</span></div>
      <div className="slip-row"><span>Served by</span><span>{r.staff_name}</span></div>
      {r.member && st.receipt_show_member && <div className="slip-row"><span>Member</span><span>{r.member.member_no}</span></div>}
      <hr />
      {r.lines.map((l) => (
        <div key={l.id} className="slip-line">
          <div className="slip-row"><b>{l.name}</b><span>{randCents(l.line_cents)}</span></div>
          <div className="slip-sub">
            {l.sell_by === "gram" ? grams(l.qty) : `${Number(l.qty)} ×`} @ {randCents(l.unit_price_cents)}{l.sell_by === "gram" ? "/g" : ""}{l.batch_code && st.receipt_show_batch ? ` · Batch ${l.batch_code}` : ""}
            {Number(l.refunded_qty) > 0 && <> · returned {l.sell_by === "gram" ? grams(l.refunded_qty) : Number(l.refunded_qty)}</>}
          </div>
        </div>
      ))}
      <hr />
      <div className="slip-row slip-total"><span>TOTAL</span><span>R {randCents(r.total_cents)}</span></div>
      {(r.vat_cents > 0 || st.vat_registered) && <>
        <div className="slip-row"><span>Incl. VAT{rates.length === 1 ? ` ${rates[0]}%` : ""}</span><span>{randCents(r.vat_cents)}</span></div>
        <div className="slip-row"><span>Excl. VAT</span><span>{randCents(r.total_cents - r.vat_cents)}</span></div>
      </>}
      <hr />
      {r.payments.map((p, i) => (
        <div key={i} className="slip-row"><span>{METHOD_LABEL[p.method]}{p.method === "cash" && p.tendered_cents && p.tendered_cents !== p.amount_cents ? ` (given ${randCents(p.tendered_cents)})` : ""}</span><span>{randCents(p.amount_cents)}</span></div>
      ))}
      {r.change_cents > 0 && <div className="slip-row"><span>Change</span><span>{randCents(r.change_cents)}</span></div>}
      {refunded > 0 && <div className="slip-row"><span>Refunded</span><span>-{randCents(refunded)}</span></div>}
      {r.status === "voided" && <div className="slip-center slip-void">Voided {r.voided_at ? fmtTime(r.voided_at, true, r.shop.timezone) : ""}{r.voided_by_name ? <> by <span className="nowrap">{r.voided_by_name}</span></> : ""}<br />{r.void_reason}</div>}
      <hr />
      <div className="slip-center slip-foot">
        {r.offline && <>Made during a power or internet outage. The final sale number is issued when the till reconnects; quote the reference above.<br /></>}
        {!r.offline && r.offline_at && <>Sold offline at {fmtTime(r.offline_at, true, r.shop.timezone)}.<br /></>}
        {st.receipt_footer ? <div className="slip-note">{st.receipt_footer}</div> : <>Thank you for visiting {r.shop.name}.<br />Keep this slip for returns.<br /></>}
        <span>CannaPOS · KingFisher Retail Solutions</span>
      </div>
    </div>
  );
}

// Prints only the slip. The hidden copy lives outside the page layout so the 80 mm print is clean.
export function printReceipt() {
  setTimeout(() => window.print(), 150);
}

export function PrintableReceipt({ r, copy }: { r: R; copy?: boolean }) {
  const width = useHardware().receipt.width; // this till's paper: 58 or 80 mm (Hardware menu)
  return <div id="print-receipt" data-paper={width} aria-hidden><ReceiptSlip r={r} copy={copy} /></div>;
}
