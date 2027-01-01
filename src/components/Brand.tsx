import type { ReactNode } from "react";

/** The brand stage on the left of the sign-in, sign-up and supplier pages (compact header on phones). */
export function BrandPanel({ sub = "Tills, stock, members and every branch, in one place." }: { sub?: string }) {
  return (
    <aside className="brand">
      <img className="mark" src="/brand/kingfisher-mark-hd.webp" alt="" width={1400} height={1309} />
      <div className="foot">
        <img className="wordmark" src="/brand/kingfisher-wordmark-dark.webp" alt="KingFisher CannaPOS" />
        <p className="brand-tag">One Platform.<br /><span>Total Control.</span></p>
        <p className="sub">{sub}</p>
      </div>
    </aside>
  );
}

export function Logo({ className = "logo" }: { className?: string }) {
  return <img className={className} src="/brand/kingfisher-logo-dark.webp" alt="KingFisher CannaPOS Retail Solutions" width={1000} height={455} />;
}

export function CenterCard({ children }: { children: ReactNode }) {
  return (
    <div className="center-page">
      <div className="card">
        <Logo className="logo" />
        {children}
      </div>
    </div>
  );
}
