import { useNet } from "../lib/net";

export function OnlineStatus({ signIn = false }: { signIn?: boolean }) {
  const online = useNet();
  return online
    ? <span className="online"><span className="dot on" />Online</span>
    : <span className="offline"><span className="dot off" />{signIn ? "Offline · signing in needs the internet" : "Offline · selling still works"}</span>;
}
