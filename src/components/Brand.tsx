import type { ReactNode } from "react";

export function BrandPanel({ product = "Checkout" }: { product?: string }) {
  return (
    <aside className="brand">
      <span />
      <img className="mark" src="/brand/kingfisher-mark-hd.webp" alt="KingFisher" width={1400} height={1309} />
      <div>
        <img className="wordmark" src="/brand/kingfisher-wordmark-dark.webp" alt="KingFisher" />
        <div className="subline" style={{ marginTop: 14 }}>{product}</div>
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
