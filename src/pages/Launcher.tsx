import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Logo } from "../components/Brand";
import Icon from "../components/Icon";
import { OnlineStatus } from "../components/Online";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { chooseShop } from "../lib/products";
import { setWorkspace } from "../lib/workspace";

interface ShopFig { id: string; name: string; code: string; sales_cents: number; sales_count: number; members_served: number; last_week_cents: number }
interface Overview { shops: ShopFig[]; pending_members: number; staff_active: number }

const rand = (c: number) => `R ${(c / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const short = (c: number) => (c >= 100_000_00 ? `R ${Math.round(c / 100_000)}k` : c >= 1000_00 ? `R ${(c / 100_000).toFixed(1).replace(".0", "")}k` : `R ${Math.round(c / 100)}`);
function greeting(): string { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; }

// Restructure Phase A: the first screen after an owner or manager signs in. Choose where to work.
export default function Launcher() {
  const { state, lock } = useAuth();
  const nav = useNavigate();
  const [data, setData] = useState<Overview | null>(null);
  const [setup, setSetup] = useState<number | null>(null);
  const token = state.status === "ready" ? state.session.access_token : "";
  useEffect(() => {
    if (!token) return;
    void supabase.rpc("workspace_overview").then(({ data: d }) => { if (d) setData(d as Overview); });
    // A new business goes through the setup wizard first (unless the owner chose "Finish later" in this session).
    void supabase.rpc("setup_status").then(({ data: s }) => {
      const st = s as { needs_wizard?: boolean; progress?: Record<string, string> } | null;
      if (!st?.needs_wizard) return;
      if (sessionStorage.getItem("cannapos.setupLater")) setSetup(Object.keys(st.progress ?? {}).length);
      else nav("/welcome", { replace: true });
    });
  }, [token, nav]);
  if (state.status !== "ready") return null;
  const { staff } = state;
  const owner = staff.role === "owner";
  const shops = data?.shops ?? [];
  const total = shops.reduce((a, s) => a + s.sales_cents, 0);
  const lastWeek = shops.reduce((a, s) => a + s.last_week_cents, 0);
  const count = shops.reduce((a, s) => a + s.sales_count, 0);
  const served = shops.reduce((a, s) => a + s.members_served, 0);
  const change = lastWeek > 0 ? ((total - lastWeek) / lastWeek) * 100 : null;
  const top = Math.max(1, ...shops.map((s) => s.sales_cents));
  const leader = shops[0] && shops[0].sales_cents > 0 ? shops[0].name : null;
  const day = new Date().toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long", timeZone: "Africa/Johannesburg" });
  const openShop = (id: string) => { setWorkspace("shop"); chooseShop(id); nav("/today"); };
  const goHq = () => { setWorkspace("hq"); nav("/hq"); };

  return (
    <div className="launch">
      <section className="launch-hero">
        <Logo className="launch-logo" />
        <img className="launch-bird" src="/brand/kingfisher-mark-hd.webp" alt="" width={1400} height={1309} />
        <div className="launch-greet">
          <div className="eyebrow">{day}</div>
          <h1>{greeting()},<br />{staff.full_name.split(" ")[0]}.</h1>
          <p>{data ? (shops.length > 1
            ? <>Where do you want to work? Your {shops.length} branches sold {short(total)} today.{leader && <> {leader} is leading.</>}</>
            : <>Where do you want to work? {shops[0]?.name ?? "Your shop"} sold {short(total)} today.</>)
            : "Where do you want to work?"}</p>
        </div>
      </section>
      <section className="launch-pick">
        {setup !== null && (
          <Link className="launch-setup" to="/welcome"><span className="lt-ic ember"><Icon name="spark" size={22} /></span>
            <span><b>Finish setting up</b><small>{setup} of 7 steps done. Pick up where you left off.</small></span><Icon name="right" size={18} /></Link>
        )}
        <div className="launch-head"><h2>Choose your workspace</h2><span className="pill"><OnlineStatus /></span></div>
        <div className={`launch-tiles${owner ? "" : " solo"}`}>
          {owner && (
            <button className="lt lt-hq" onClick={goHq}>
              <span className="lt-go"><Icon name="right" size={18} /></span>
              <span className="lt-ic plumage"><Icon name="analytics" size={26} /></span>
              <h3>Owner HQ</h3>
              <p>All branches side by side: sales, people, reports and settings.</p>
              <div className="lt-big">{rand(total)}</div>
              <div className="lt-sub">{change !== null && <span className={change >= 0 ? "up" : "down"}>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(1)}%</span>} today{change !== null ? " vs last week" : ""} · all branches</div>
              {shops.length > 1 && (
                <div className="lt-bars" aria-hidden>
                  {shops.slice(0, 8).map((s) => <div key={s.id}><i style={{ height: `${Math.max(4, (s.sales_cents / top) * 100)}%` }} /><span>{s.name}</span></div>)}
                </div>
              )}
              <div className="lt-mini">
                <div><small>Sales</small><b>{count.toLocaleString("en-ZA")}</b></div>
                <div><small>Members served</small><b>{served.toLocaleString("en-ZA")}</b></div>
                <div><small>To approve</small><b className={data?.pending_members ? "em" : ""}>{data?.pending_members ?? "–"}</b></div>
              </div>
            </button>
          )}
          <div className="lt lt-shops">
            <div className="lt-row"><span className="lt-ic light"><Icon name="shops" size={26} /></span><h3>{owner ? "Shops" : "Your shop"}</h3></div>
            <p>{owner ? "Step into one branch: today, stock, members and cash-ups." : "Today, stock, members and cash-ups."}</p>
            <div className="lt-branches">
              {shops.map((s) => (
                <button key={s.id} className="lt-br" onClick={() => openShop(s.id)}>
                  <i className={s.sales_count > 0 ? "" : "idle"} /><span className="nm">{s.name}</span><span className="amt">{short(s.sales_cents)}</span>
                </button>
              ))}
              {data && shops.length === 0 && <span className="muted small">No shops yet.</span>}
            </div>
          </div>
          <Link className="lt lt-h" to="/staff" onClick={() => setWorkspace(owner ? "hq" : "shop")}>
            <span className="lt-ic light"><Icon name="key" size={24} /></span>
            <span className="lt-t"><h3>Logins &amp; people</h3><p>Staff, PINs and roles{data ? ` · ${data.staff_active} active` : ""}</p></span>
            <span className="lt-go"><Icon name="right" size={18} /></span>
          </Link>
          <Link className="lt lt-h" to="/checkout" onClick={() => setWorkspace("shop")}>
            <span className="lt-ic light"><Icon name="checkout" size={24} /></span>
            <span className="lt-t"><h3>Open a till</h3><p>Sell on this device, tagged to you.</p></span>
            <span className="lt-go"><Icon name="right" size={18} /></span>
          </Link>
          <Link className="lt lt-h" to="/market">
            <span className="lt-ic light"><Icon name="store" size={24} /></span>
            <span className="lt-t"><h3>KingFisher Market</h3><p>Order stock straight from approved suppliers, delivered into your stock.</p></span>
            <span className="lt-go"><Icon name="right" size={18} /></span>
          </Link>
          {staff.is_superuser && (
            <Link className="lt lt-h lt-su" to="/console" onClick={() => setWorkspace("hq")}>
              <span className="lt-ic ember"><Icon name="crown" size={24} /></span>
              <span className="lt-t"><h3>Licensing portal</h3><p>KingFisher super user only. Clients, licences and renewals.</p></span>
              <span className="lt-go"><Icon name="right" size={18} /></span>
            </Link>
          )}
        </div>
        <div className="launch-foot">
          <span>Signed in as <b>{staff.full_name}</b></span>
          <button className="btn small ghost" onClick={() => void lock()}><Icon name="lock" size={15} />Sign out</button>
        </div>
      </section>
    </div>
  );
}
