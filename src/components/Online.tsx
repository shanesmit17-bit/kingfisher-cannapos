import { useOnline } from "../lib/useOnline";

export function OnlineStatus() {
  const online = useOnline();
  return online
    ? <span className="online"><span className="dot on" />Online</span>
    : <span className="offline"><span className="dot off" />Offline. Sign-in needs the internet for now.</span>;
}
