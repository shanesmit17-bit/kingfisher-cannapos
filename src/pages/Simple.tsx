import { CenterCard } from "../components/Brand";
import { useAuth } from "../lib/auth";

export function NoAccess() {
  const { signOut } = useAuth();
  return (
    <CenterCard>
      <h2>No staff access yet</h2>
      <p className="muted">You're signed in, but this account isn't linked to an active staff member. Ask the owner to add you, or to switch your account back on.</p>
      <button className="btn block" onClick={() => void signOut()}>Sign out</button>
    </CenterCard>
  );
}

export function NotConfigured() {
  return (
    <CenterCard>
      <h2>Almost there</h2>
      <p className="muted">This copy of CannaPOS isn't connected to its database yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the Cloudflare Pages settings, then redeploy.</p>
    </CenterCard>
  );
}

export function Loading() {
  return <div className="center-page"><img src="/brand/kingfisher-mark-hd.webp" alt="Loading" width={120} style={{ width: 120, height: "auto", opacity: 0.9 }} /></div>;
}
