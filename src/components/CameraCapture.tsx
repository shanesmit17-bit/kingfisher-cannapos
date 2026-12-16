import { useEffect, useRef, useState } from "react";
import { canvasToJpeg } from "../lib/members";

interface Props { facing: "environment" | "user"; guide: "id_photo" | "selfie" | "product"; maxSide?: number; onCapture: (photo: Blob) => void; onClose: () => void; onFallback: () => void }

// In-app camera. Stays inside CannaPOS (the phone's camera app can make the browser reload the page and lose the sign-up),
// and gives a sensible photo size straight away.
export default function CameraCapture({ facing, guide, maxSide = 1600, onCapture, onClose, onFallback }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't open the camera here. Choose a photo instead.");
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => {
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        const v = video.current!;
        v.srcObject = s;
        v.onloadedmetadata = () => { void v.play(); setReady(true); };
      })
      .catch(() => setError("The camera isn't available here. Allow camera access for this site in the browser, or choose a photo instead."));
    return () => { cancelled = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [facing]);

  async function snap() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    setBusy(true);
    const scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    try {
      const blob = await canvasToJpeg(v, Math.round(v.videoWidth * scale), Math.round(v.videoHeight * scale));
      navigator.vibrate?.(40);
      onCapture(blob);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Camera">
      <div className="modal-card camera-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>{guide === "id_photo" ? "Photograph the ID" : guide === "product" ? "Product photo" : "Member photo"}</h3>
          <button className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        {error ? (
          <>
            <div className="error">{error}</div>
            <button className="btn primary" onClick={onFallback}>Choose a photo instead</button>
          </>
        ) : (
          <>
            <div className={`camera ${facing === "user" ? "mirror" : ""}`}>
              <video ref={video} playsInline muted />
              <span className={`camera-guide ${guide}`} aria-hidden />
              {!ready && <span className="camera-wait">Starting camera…</span>}
            </div>
            <p className="small muted" style={{ textAlign: "center" }}>
              {guide === "id_photo" ? "Fill the frame with the ID. Avoid glare, keep it sharp." : guide === "product" ? "Product in the square, on a plain background, in good light." : "Face in the oval, looking at the camera."}
            </p>
            <button className="btn primary shutter" onClick={() => void snap()} disabled={!ready || busy}>{busy ? "Saving…" : "Take photo"}</button>
          </>
        )}
      </div>
    </div>
  );
}
