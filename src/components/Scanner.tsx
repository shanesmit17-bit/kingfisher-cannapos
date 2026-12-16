import { useEffect, useRef, useState } from "react";

interface Props { onResult: (text: string) => void; onClose: () => void; title?: string; hint?: string; barcodes?: boolean }

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

// Camera scanner for member cards (QR) and products (barcodes and QR). Uses the browser's built-in detector where it exists;
// otherwise jsQR (QR only) or ZXing (barcodes too, loaded only when needed).
export default function Scanner({ onResult, onClose, title = "Scan member card", hint = "Hold the member's card QR code inside the frame.", barcodes = false }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    const detector = BD ? new BD({ formats: barcodes ? ["qr_code", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"] : ["qr_code"] }) : null;
    // jsQR is only needed when the browser has no built-in scanner (iPad, Firefox, desktop): load it then.
    let jsQR: typeof import("jsqr").default | null = null;
    if (!detector) void import("jsqr").then((m) => { jsQR = m.default; });
    let zxing: { decodeFromCanvas: (c: HTMLCanvasElement) => { getText: () => string } } | null = null;
    if (!detector && barcodes) {
      void import("@zxing/browser").then((m) => { zxing = new m.BrowserMultiFormatReader() as unknown as typeof zxing; });
    }

    async function tick() {
      if (stopped) return;
      const v = video.current;
      if (v && v.readyState >= 2) {
        try {
          let text: string | null = null;
          if (detector) {
            const found = await detector.detect(v);
            text = found[0]?.rawValue ?? null;
          } else {
            const w = 640, h = Math.round((v.videoHeight / v.videoWidth) * 640) || 480;
            canvas.width = w; canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            text = jsQR ? jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data ?? null : null;
            if (!text && zxing) { try { text = zxing.decodeFromCanvas(canvas).getText(); } catch { /* nothing in this frame */ } }
          }
          if (text) { stopped = true; navigator.vibrate?.(60); onResult(text); return; }
        } catch { /* keep trying */ }
      }
      raf = requestAnimationFrame(() => void tick());
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't open the camera here. Type the details instead.");
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (stopped) { s.getTracks().forEach((t) => t.stop()); return; } // closed before the camera started
        stream = s;
        if (video.current) { video.current.srcObject = s; void video.current.play(); }
        raf = requestAnimationFrame(() => void tick());
      })
      .catch(() => setError("The camera isn't available. Allow camera access in the browser, or type the member's details instead."));

    return () => { stopped = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, [onResult, barcodes]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>{title}</h3>
          <button className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        {error ? <div className="error">{error}</div> : (
          <div className="scanner">
            <video ref={video} playsInline muted />
            <div className={`scanner-frame ${barcodes ? "wide" : ""}`} aria-hidden />
          </div>
        )}
        <p className="small muted">{hint}</p>
      </div>
    </div>
  );
}
