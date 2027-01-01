import { CenterCard } from "../components/Brand";
import { useAuth } from "../lib/auth";

export function NoAccess() {
  const { signOut } = useAuth();
  return (
    <CenterCard>
      <h2>No staff access yet</h2>
      <p className="muted">You're signed in, but this account isn't linked to an active staff member. Ask the owner to add you, or to switch your account back on. New business? KingFisher sets up your licence first, then you sign in from the invite email.</p>
      <button className="btn block" onClick={() => void signOut()}>Sign out</button>
    </CenterCard>
  );
}

export function NotConfigured() {
  return (
    <CenterCard>
      <h2>Almost there</h2>
      <p className="muted">This copy of CannaPOS isn't connected to its database yet. In Cloudflare, open the kingfisher-cannapos Worker, then Settings → Build → Variables and secrets, add VITE_SUPABASE_ANON_KEY (the Supabase publishable key), and retry the build.</p>
    </CenterCard>
  );
}

export function Loading() {
  return <div className="center-page"><img src="/brand/kingfisher-mark-hd.webp" alt="Loading" width={120} style={{ width: 120, height: "auto", opacity: 0.9 }} /></div>;
}

export function ConnectionProblem({ message }: { message: string }) {
  const { refresh, signOut } = useAuth();
  return (
    <CenterCard>
      <h2>{message}</h2>
      <p className="muted">Check the internet connection, then try again. Nothing has been changed.</p>
      <button className="btn primary block" onClick={() => void refresh()}>Try again</button>
      <button className="btn ghost block" onClick={() => void signOut()}>Sign out</button>
    </CenterCard>
  );
}
