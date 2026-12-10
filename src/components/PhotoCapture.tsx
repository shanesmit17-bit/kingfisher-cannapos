import { useEffect, useRef, useState } from "react";
import { compressPhoto, uploadMemberFile, type FileKind } from "../lib/members";
import { friendlyError } from "../lib/supabase";
import CameraCapture from "./CameraCapture";

interface Props {
  memberId: string;
  kind: Exclude<FileKind, "signature">;
  done?: boolean;
  onUploaded: () => void;
}

const COPY = {
  id_photo: { title: "ID document", hint: "Photograph the ID book, card or passport page flat, in good light, with all four corners showing.", camera: "environment", cta: "Open camera" },
  selfie: { title: "Member photo", hint: "A clear, front-facing photo of the member's face. No sunglasses or hats.", camera: "user", cta: "Open camera" },
} as const;

// In-app camera (or a chosen photo) → small JPEG without location data → private upload. If saving fails, the photo stays
// on screen with a Try again button, so nothing has to be retaken.
export default function PhotoCapture({ memberId, kind, done, onUploaded }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState<Blob | null>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(Boolean(done));
  const c = COPY[kind];

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function save(photo: Blob) {
    setError("");
    setBusy(true);
    setPending(photo);
    setPreview((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(photo); });
    try {
      await uploadMemberFile(memberId, kind, photo);
      setSaved(true);
      setPending(null);
      onUploaded();
    } catch (e) {
      setSaved(false);
      setError(friendlyError(e));
    } finally { setBusy(false); }
  }

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    setError("");
    setBusy(true);
    try { await save(await compressPhoto(file)); }
    catch (e) { setError(friendlyError(e)); setBusy(false); }
  }

  return (
    <div className="capture">
      <div className={`capture-frame ${kind}`}>
        {preview ? <img src={preview} alt={c.title} /> : (
          <div className="capture-empty">
            <span className={`capture-guide ${kind}`} aria-hidden />
            <span className="small muted">{saved ? "Saved securely. Take it again to replace it." : c.hint}</span>
          </div>
        )}
        {busy && <div className="capture-busy">Saving securely…</div>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row" style={{ flexWrap: "wrap" }}>
        {pending && !busy && <button className="btn primary" onClick={() => void save(pending)}>Try again</button>}
        <button className={`btn ${saved || pending ? "" : "primary"}`} onClick={() => setCamera(true)} disabled={busy}>{saved || preview ? "Retake" : c.cta}</button>
        <button className="btn ghost" onClick={() => input.current?.click()} disabled={busy}>Choose a photo</button>
        <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        {saved && !busy && <span className="badge ok">Saved</span>}
      </div>
      {camera && (
        <CameraCapture facing={c.camera} guide={kind}
          onCapture={(b) => { setCamera(false); void save(b); }}
          onClose={() => setCamera(false)}
          onFallback={() => { setCamera(false); input.current?.click(); }} />
      )}
    </div>
  );
}
