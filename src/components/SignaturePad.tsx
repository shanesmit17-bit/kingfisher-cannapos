import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export interface SignaturePadHandle { toBlob: () => Promise<Blob | null>; clear: () => void; isEmpty: () => boolean }

// Finger or stylus signature. Exported as a transparent-background PNG with dark ink (prints well).
const SignaturePad = forwardRef<SignaturePadHandle, { onChange?: (empty: boolean) => void }>(function SignaturePad({ onChange }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Size the drawing surface to the pad, and again whenever the pad changes size (rotating a tablet, resizing a window).
  // Resizing clears the ink, so the pad reports itself empty again.
  useEffect(() => {
    const c = canvas.current!;
    let w = 0, h = 0;
    const fit = () => {
      if (c.offsetWidth === w && c.offsetHeight === h) return;
      w = c.offsetWidth; h = c.offsetHeight;
      const ratio = Math.max(1, window.devicePixelRatio || 1);
      c.width = w * ratio;
      c.height = h * ratio;
      const ctx = c.getContext("2d")!;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#0a2a33";
      setEmpty(true);
      onChangeRef.current?.(true);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  function point(e: React.PointerEvent) {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function down(e: React.PointerEvent) {
    e.preventDefault();
    canvas.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    const ctx = canvas.current!.getContext("2d")!;
    const p = point(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }
  function move(e: React.PointerEvent) {
    if (!drawing.current) return;
    const ctx = canvas.current!.getContext("2d")!;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    if (empty) { setEmpty(false); onChange?.(false); }
  }
  function up() { drawing.current = false; }

  useImperativeHandle(ref, () => ({
    isEmpty: () => empty,
    clear: () => {
      const c = canvas.current!;
      c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
      setEmpty(true);
      onChange?.(true);
    },
    toBlob: () => new Promise((resolve) => canvas.current!.toBlob((b) => resolve(b), "image/png")),
  }), [empty, onChange]);

  return (
    <div className="sigpad">
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Signature area" />
      {empty && <span className="sigpad-hint">Sign here</span>}
      <span className="sigpad-line" aria-hidden />
    </div>
  );
});
export default SignaturePad;
