import { useEffect, useRef, useState } from "react";
import CameraCapture from "./CameraCapture";
import { productPhotoUrl, shrinkProductPhoto } from "../lib/productPhotos";
import { friendlyError } from "../lib/supabase";

interface Props {
  path: string | null;               // the saved photo, if any
  pending: Blob | null | undefined;  // a new photo waiting to be saved (null = remove the photo)
  onChange: (photo: Blob | null) => void;
}

// Snap a photo with the in-app camera or choose one from the device. The photo is shrunk before it is kept.
export default function ProductPhotoPicker({ path, pending, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!pending) { setPreview(null); return; }
    const url = URL.createObjectURL(pending);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pending]);

  async function use(file: Blob | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    setError(""); setBusy(true);
    try { onChange(await shrinkProductPhoto(file)); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }

  const shown = pending === null ? null : preview ?? productPhotoUrl(path);
  return (
    <div className="field">
      <label>Product photo</label>
      <div className="photo-pick">
        <div className="photo-frame">
          {shown ? <img src={shown} alt="Product" /> : <span className="small muted">No photo yet</span>}
          {busy && <div className="capture-busy">Preparing photo…</div>}
        </div>
        <div className="photo-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => setCamera(true)}>📷 Snap a photo</button>
          <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>Upload a photo</button>
          {shown && <button type="button" className="btn ghost small" disabled={busy} onClick={() => onChange(null)}>Remove photo</button>}
          <span className="small muted">Square works best. Photos are shrunk on this device before saving.</span>
          <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void use(e.target.files?.[0])} />
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {camera && (
        <CameraCapture facing="environment" guide="product" maxSide={1024}
          onCapture={(b) => { setCamera(false); onChange(b); }}
          onClose={() => setCamera(false)}
          onFallback={() => { setCamera(false); input.current?.click(); }} />
      )}
    </div>
  );
}
