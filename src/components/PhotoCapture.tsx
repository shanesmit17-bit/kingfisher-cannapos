import { useEffect, useRef, useState } from "react";
import { compressPhoto, uploadMemberFile, type FileKind } from "../lib/members";
import { friendlyError } from "../lib/supabase";

interface Props {
  memberId: string;
  kind: Exclude<FileKind, "signature">;
  done?: boolean;
  onUploaded: () => void;
}

const COPY = {
  id_photo: { title: "ID document", hint: "Photograph the ID book, card or passport page flat, in good light, with all four corners showing.", camera: "environment", cta: "Take ID photo" },
  selfie: { title: "Member photo", hint: "A clear, front-facing photo of the member's face. No sunglasses or hats.", camera: "user", cta: "Take member photo" },
} as const;

// Camera capture → shrink and strip location data → private upload. The photo never touches the device's gallery.
export default function PhotoCapture({ memberId, kind, done, onUploaded }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(Boolean(done));
  const c = COPY[kind];

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const small = await compressPhoto(file);
      setPreview(URL.createObjectURL(small));
      await uploadMemberFile(memberId, kind, small);
      setSaved(true);
      onUploaded();
    } catch (e) {
      setError(friendlyError(e));
      setSaved(false);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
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
        {busy && <div className="capture-busy">Encrypting and saving…</div>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row" style={{ flexWrap: "wrap" }}>
        <label className={`btn ${saved ? "" : "primary"}`}>
          {saved ? "Retake" : c.cta}
          <input ref={input} type="file" accept="image/jpeg,image/png,image/heic,image/*" capture={c.camera} hidden onChange={(e) => void pick(e.target.files?.[0])} disabled={busy} />
        </label>
        {saved && !busy && <span className="badge ok">Saved</span>}
      </div>
    </div>
  );
}
