import { useEffect, useState } from "react";
import { onDisplay, type DisplayState } from "../lib/hardware";

// Customer-facing screen. Open it on a second monitor or tablet beside the till (same browser).
export default function CustomerDisplay() {
  const [s, setS] = useState<DisplayState>({ kind: "idle" });
  useEffect(() => onDisplay(setS), []);
  useEffect(() => { document.title = "CannaPOS · Customer display"; }, []);
  return (
    <div className="cdisp">
      <img className="cd-logo" src="/brand/kingfisher-logo-dark.webp" alt="KingFisher CannaPOS" />
      {s.kind === "idle" && <div className="cd-idle"><h1>{s.welcome || "Welcome"}</h1><p>{s.shop ?? ""}</p></div>}
      {s.kind === "cart" && (
        <div className="cd-cart">
          {s.member && <div className="cd-hi">Hi {s.member} 👋</div>}
          <ul>{(s.lines ?? []).map((l, i) => <li key={i}><span>{l.name}<small>{l.qty}</small></span><b>{l.amount}</b></li>)}</ul>
          <div className="cd-total"><span>Total</span><b>{s.total}</b></div>
        </div>
      )}
      {s.kind === "paid" && <div className="cd-idle"><h1>Thank you!</h1>{s.change ? <p className="cd-change">Your change: <b>{s.change}</b></p> : <p>Paid {s.total}</p>}</div>}
    </div>
  );
}
