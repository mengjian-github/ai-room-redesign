"use client";

// The free wall color editor: everything happens in this browser tab, on the
// visitor's own photo. No upload, no account, no network call after the page
// has loaded (the sample image is part of the site).
//
// How it works: the photo is drawn to a canvas; the visitor taps a wall and a
// flood fill (tolerance against the tapped pixel's colour) marks the region;
// the region is repainted with the chosen paint colour, keeping the photo's
// own shading and texture; before/after compares with a slider; Export writes
// a clean PNG. Undo stacks the last masks; Start over clears everything.

import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import { Dropzone, Field, Fields, PrimaryAction, ToolFrame } from "@/components/Layout";
import type { UiStrings } from "@/lib/ui-strings";
import { formatMessage } from "@/lib/ui-strings";
import { track } from "@/lib/shipsite-events";

const MAX_EDGE = 1600; // the working canvas never exceeds this on its long edge
const PALETTE: { name: string; hex: string }[] = [
  { name: "Warm White", hex: "#EFE6DA" },
  { name: "Sage Green", hex: "#A8B79A" },
  { name: "Deep Teal", hex: "#2F5D62" },
  { name: "Terracotta", hex: "#B96A4B" },
  { name: "Dusty Blue", hex: "#8FA7C4" },
  { name: "Charcoal", hex: "#3B3B3D" },
];

type Status = "idle" | "decoding" | "ready" | "error";

function hexToRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

type Frame = { source: ImageData; output: ImageData; mask: Uint8Array };
type Spot = { x: number; y: number };
type Stroke = { id: number; start: Spot; last: Spot; moved: boolean; saved: Uint8Array };

// Read image positions, not percentages of the letterbox around it.
function hitPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number): Spot | null {
  const box = canvas.getBoundingClientRect();
  const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
  if (!(scale > 0)) return null;
  const x = Math.floor((clientX - box.left - (box.width - canvas.width * scale) / 2) / scale);
  const y = Math.floor((clientY - box.top - (box.height - canvas.height * scale) / 2) / scale);
  return x >= 0 && x < canvas.width && y >= 0 && y < canvas.height ? { x, y } : null;
}

function fill(frame: Frame, point: Spot, tolerance: number) {
  const { source: { width: w, height: h, data }, mask } = frame;
  const start = point.y * w + point.x;
  // A wall can span many tones in soft light. Follow those gradual shifts,
  // but stop at abrupt changes on either side of a pixel (trim and corners).
  const limit = 3 * (tolerance * 2.7) ** 2;
  const edge = 3 * (tolerance * 0.32) ** 2;
  const delta = (i: number, k: number) => {
    const a = 4 * i, b = 4 * k;
    return (data[a] - data[b]) ** 2 + (data[a + 1] - data[b + 1]) ** 2 + (data[a + 2] - data[b + 2]) ** 2;
  };
  const visited = new Uint8Array(mask.length);
  const queue = new Uint32Array(mask.length);
  let read = 0, write = 0;
  function visit(i: number, from: number) {
    if (visited[i] || delta(i, from) > edge) return;
    visited[i] = 1;
    if (!data[i * 4 + 3] || delta(i, start) > limit) return;
    mask[i] = 255;
    const x = i % w;
    if (i !== start && (
      (x > 0 && x + 1 < w && delta(i - 1, i + 1) > edge)
      || (i >= w && i + w < w * h && delta(i - w, i + w) > edge)
    )) return;
    queue[write++] = i;
  }
  visit(start, start);
  while (read < write) {
    const i = queue[read++];
    if (i % w > 0) visit(i - 1, i);
    if (i % w < w - 1) visit(i + 1, i);
    if (i >= w) visit(i - w, i);
    if (i + w < w * h) visit(i + w, i);
  }
}

function strokeLine(frame: Frame, a: Spot, b: Spot, diameter: number, erase: boolean) {
  const { source: { width: w, height: h, data }, mask } = frame;
  const radius = diameter / 2;
  const count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (radius * 0.45)));
  for (let n = 0; n <= count; n++) {
    const cx = a.x + (b.x - a.x) * n / count;
    const cy = a.y + (b.y - a.y) * n / count;
    for (let y = Math.max(0, Math.ceil(cy - radius)); y <= Math.min(h - 1, cy + radius); y++) {
      const dx = Math.sqrt(Math.max(0, radius * radius - (y - cy) ** 2));
      for (let x = Math.max(0, Math.ceil(cx - dx)); x <= Math.min(w - 1, cx + dx); x++) {
        const idx = y * w + x;
        if (data[idx * 4 + 3]) mask[idx] = erase ? 0 : 255;
      }
    }
  }
}

// The output buffer has no divider. Only the preview canvas gets a split.
function tint({ source, mask, output }: Frame, color: string) {
  const src = source.data, out = output.data;
  const [r, g, b] = hexToRgb(color);
  out.set(src);
  let painted = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const j = i * 4;
    const light = luminance(src[j], src[j + 1], src[j + 2]);
    const shade = Math.max(0.08, light / 176);
    out[j] = r * shade * 0.91 + src[j] * 0.09;
    out[j + 1] = g * shade * 0.91 + src[j + 1] * 0.09;
    out[j + 2] = b * shade * 0.91 + src[j + 2] * 0.09;
    painted++;
  }
  return painted;
}

function show(canvas: HTMLCanvasElement | null, frame: Frame, afterPercent: number) {
  const { source, output } = frame;
  const { width, height } = source;
  if (!canvas) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const split = Math.round(width * (100 - afterPercent) / 100);
  // putImageData ignores a clipping path. Its dirty rectangle limits the original.
  if (split < width) ctx.putImageData(output, 0, 0);
  if (split > 0) ctx.putImageData(source, 0, 0, 0, 0, split, height);
  if (split > 0 && split < width) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(split - 1, 0, 2, height);
  }
}

function navigateChoices(event: React.KeyboardEvent<HTMLDivElement>) {
  const direction = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1
    : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
  if (!direction) return;
  const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const index = choices.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next = choices[(index + direction + choices.length) % choices.length];
  next.focus();
  next.click();
}

export default function WallRecolor({ strings: t, sampleSrc }: { strings: UiStrings; sampleSrc: string }) {
  const display = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<Frame | null>(null);
  const undoStack = useRef<Uint8Array[]>([]);
  const stroke = useRef<Stroke | null>(null);
  const generation = useRef(0);
  const paintTick = useRef(0);
  const usedRef = useRef(false);
  const completedRef = useRef(false);
  const sampleRef = useRef(false);
  const [status, setStatus] = useState<Status>("idle");
  const [issue, setIssue] = useState("");
  const [errorReason, setErrorReason] = useState("");
  const [over, setOver] = useState(false);
  const [color, setColor] = useState(PALETTE[1].hex);
  const [brush, setBrush] = useState<"add" | "erase">("add");
  const [tolerance, setTolerance] = useState(32);
  const [brushSize, setBrushSize] = useState(24);
  const [compare, setCompare] = useState(100);
  const [canUndo, setCanUndo] = useState(false);
  const [hasPaint, setHasPaint] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [scaledSize, setScaledSize] = useState<{ width: number; height: number } | null>(null);
  const [fileName, setFileName] = useState("");
  const [saved, setSaved] = useState(false);
  const ready = status === "ready";
  const reading = status === "decoding";
  const state = status === "error" ? "error" : reading ? "working" : hasPaint ? "success" : "idle";

  useEffect(() => () => { generation.current++; cancelAnimationFrame(paintTick.current); }, []);
  useEffect(() => {
    if (ready && frameRef.current) show(display.current, frameRef.current, compare);
  }, [ready, compare]);

  function resetTool() {
    cancelAnimationFrame(paintTick.current);
    stroke.current = null;
    undoStack.current = [];
    setCanUndo(false);
    setSaved(false);
    setIssue("");
    setBrush("add");
    setCompare(100);
    setTolerance(32);
    setBrushSize(24);
    setHasPaint(false);
    setColor(PALETTE[1].hex);
  }

  function startOver() {
    generation.current++;
    frameRef.current = null;
    setScaledSize(null);
    resetTool();
    setStatus("idle");
  }

  async function loadBitmap(source: File | string) {
    if (reading || exporting) return;
    const token = ++generation.current;
    const fail = (reason: string, text: string) => {
      if (generation.current !== token) return;
      setErrorReason(reason);
      setIssue(text);
      setStatus(frameRef.current ? "ready" : "error");
      track("task-failed", { reason });
    };
    setIssue("");
    setSaved(false);
    setOver(false);
    if (typeof source !== "string") {
      if (!/^image\/(jpeg|png|webp)$/.test(source.type)) return fail("unsupported_format", t.errorType);
      if (source.size > 50 * 1024 * 1024) return fail("too_large", formatMessage(t.errorTooLarge, { limit: "50 MB" }));
    }
    setStatus("decoding");
    let temporary: string | undefined;
    try {
      const img = new Image();
      img.src = typeof source === "string" ? source : (temporary = URL.createObjectURL(source));
      await img.decode();
      if (generation.current !== token) return;
      const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("decode");
      ctx.drawImage(img, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h);
      const output = ctx.createImageData(w, h);
      output.data.set(pixels.data);
      frameRef.current = { source: pixels, output, mask: new Uint8Array(w * h) };
      resetTool();
      setScaledSize(scale < 1 ? { width: w, height: h } : null);
      show(display.current, frameRef.current, 100);
      setFileName(typeof source === "string" ? "" : source.name);
      setStatus("ready");
      sampleRef.current = typeof source === "string";
      track(sampleRef.current ? "sample-load" : "photo-load", { width: w, height: h });
      if (!sampleRef.current && !usedRef.current) {
        usedRef.current = true;
        track("task_start", { surface: "photo" });
      }
    } catch {
      fail("decode", t.errorDecode);
    } finally {
      if (temporary) URL.revokeObjectURL(temporary);
    }
  }

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (file) void loadBitmap(file);
    event.currentTarget.value = "";
  }

  function refresh(next = color) {
    const frame = frameRef.current;
    if (!frame) return 0;
    cancelAnimationFrame(paintTick.current);
    const pixels = tint(frame, next);
    setHasPaint(pixels > 0);
    setSaved(false);
    setIssue("");
    setCompare(100);
    show(display.current, frame, 100);
    return pixels;
  }

  function begin(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!ready || exporting || event.button !== 0 || stroke.current) return;
    const frame = frameRef.current;
    const start = hitPoint(event.currentTarget, event.clientX, event.clientY);
    if (!frame || !start) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    stroke.current = { id: event.pointerId, start, last: start, moved: false, saved: frame.mask.slice() };
  }

  function move(event: ReactPointerEvent<HTMLCanvasElement>) {
    const line = stroke.current, frame = frameRef.current;
    if (!line || !frame || event.pointerId !== line.id) return;
    const pt = hitPoint(event.currentTarget, event.clientX, event.clientY);
    if (!pt || (!line.moved && Math.hypot(pt.x - line.start.x, pt.y - line.start.y) < 5)) return;
    strokeLine(frame, line.last, pt, brushSize, brush === "erase");
    line.last = pt;
    line.moved = true;
    cancelAnimationFrame(paintTick.current);
    paintTick.current = requestAnimationFrame(() => refresh());
  }

  function finish(event: ReactPointerEvent<HTMLCanvasElement>) {
    const line = stroke.current, frame = frameRef.current;
    if (!line || !frame || event.pointerId !== line.id) return;
    stroke.current = null;
    if (event.type === "pointercancel") {
      frame.mask.set(line.saved);
      refresh();
      return;
    }
    if (!line.moved && brush === "add") fill(frame, line.start, tolerance);
    else strokeLine(frame, line.last, hitPoint(event.currentTarget, event.clientX, event.clientY) ?? line.last, brushSize, brush === "erase");
    if (frame.mask.some((value, i) => value !== line.saved[i])) {
      undoStack.current.push(line.saved);
      if (undoStack.current.length > 20) undoStack.current.shift();
      setCanUndo(true);
    }
    const pixels = refresh();
    if (pixels && sampleRef.current && !usedRef.current) {
      usedRef.current = true;
      track("task_start", { surface: "sample" });
    }
    if (pixels && !completedRef.current) {
      completedRef.current = true;
      track("task_complete", { surface: sampleRef.current ? "sample" : "photo" });
    }
    track("mask-confirm", { tolerance, pixels });
    if (pixels) track("color-apply", { color, pixels });
  }

  function undo() {
    const frame = frameRef.current;
    const previous = undoStack.current.pop();
    if (!frame || !previous) return;
    frame.mask.set(previous);
    setCanUndo(undoStack.current.length > 0);
    refresh();
  }

  async function exportPng() {
    const frame = frameRef.current;
    if (!frame || exporting) return;
    setExporting(true);
    setSaved(false);
    setIssue("");
    try {
      const clean = document.createElement("canvas");
      clean.width = frame.output.width;
      clean.height = frame.output.height;
      const ctx = clean.getContext("2d");
      if (!ctx) throw new Error("export");
      ctx.putImageData(frame.output, 0, 0);
      const blob = await new Promise<Blob | null>(resolve => clean.toBlob(resolve, "image/png"));
      if (!blob || frameRef.current !== frame) throw new Error("export");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = (fileName.replace(/\.[a-z0-9]+$/i, "") || "room") + "-recolored.png";
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      setSaved(true);
      track("export", { format: "png" });
    } catch {
      setIssue(t.exportError);
    } finally {
      setExporting(false);
    }
  }

  const upload = <input type="file" accept="image/jpeg,image/png,image/webp" onChange={onFile} data-shipsite-upload="" disabled={reading || exporting} />;
  return (
    <ToolFrame
      id="wall-recolor" label={t.toolTitle} className={ready ? "wr-editing" : "wr-picker"}
      state={state} error={state === "error" ? errorReason : undefined}
      input={!ready ? (
        <div onDragOver={(e) => {e.preventDefault();setOver(true);}} onDragLeave={() => setOver(false)}
          onDrop={(e) => {e.preventDefault();setOver(false);const file = e.dataTransfer.files[0];if (file) void loadBitmap(file);}}>
          <Dropzone over={over}>
            <svg className="wr-picture" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="7" width="38" height="34" rx="5"/><circle cx="17" cy="18" r="4"/><path d="m6 35 9-8 6 5 12-13 10 11"/>
            </svg>
            <p className="wr-drop-text">{reading ? t.working : t.startRecolor}</p>
            <p className="wr-types">{t.fileHint}</p>
            <div className="wr-start">
              <label className="ss-file ss-secondary wr-file-main">{t.choosePhoto}{upload}</label>
              <button type="button" className="ss-secondary" disabled={reading} onClick={() => void loadBitmap(sampleSrc)}>{t.trySample}</button>
            </div>
            {issue ? <p className="wr-error" role="alert">{issue}</p> : null}
          </Dropzone>
        </div>
      ) : null}
      result={ready ? (
        <figure className="wr-stage" data-painted={hasPaint ? "" : undefined}>
          <canvas ref={display} className="wr-canvas" onPointerDown={begin} onPointerMove={move}
            onPointerUp={finish} onPointerCancel={finish} aria-label={t.tapHint} role="img" />
          {hasPaint ? <div className="wr-compare">
            <span className="wr-compare-label">{t.before}</span>
            <input type="range" min={0} max={100} value={compare} onChange={e=>setCompare(Number(e.target.value))}
              aria-label={t.compare} className="wr-compare-range" />
            <span className="wr-compare-label">{t.after}</span>
          </div> : <figcaption className="wr-tip">{t.recolorReady}</figcaption>}
        </figure>
      ) : null}
    >
      {ready ? <div className="wr-controls">
        <Fields>
          <Field label={t.colorLabel}>
            <div className="wr-swatches" role="radiogroup" aria-label={t.colorLabel} onKeyDown={navigateChoices}>
              {PALETTE.map(swatch => <button key={swatch.hex} type="button" role="radio" aria-checked={color === swatch.hex} tabIndex={color === swatch.hex ? 0 : -1}
                className="wr-swatch" style={{background:swatch.hex}} title={swatch.name} aria-label={swatch.name}
                onClick={() => {setColor(swatch.hex);const pixels=refresh(swatch.hex);if (pixels) track("color-apply",{color:swatch.hex,pixels});}} />)}
            </div>
          </Field>
        </Fields>
        <div className="wr-actions">
          <div className="wr-toggle" role="radiogroup" aria-label={t.mode} onKeyDown={navigateChoices}>
            <button type="button" role="radio" aria-checked={brush==="add"} tabIndex={brush==="add"?0:-1} onClick={()=>setBrush("add")} className={brush==="add"?"wr-toggle-btn on":"wr-toggle-btn"}>{t.brushAdd}</button>
            <button type="button" role="radio" aria-checked={brush==="erase"} tabIndex={brush==="erase"?0:-1} onClick={()=>setBrush("erase")} className={brush==="erase"?"wr-toggle-btn on":"wr-toggle-btn"}>{t.brushErase}</button>
          </div>
          <button type="button" className="ss-secondary" onClick={undo} disabled={!canUndo}>{t.undo}</button>
        </div>
        <details className="wr-more">
          <summary>{t.options}</summary>
          <Fields>
            <Field label={t.tolerance} htmlFor="wr-tol" value={tolerance}>
              <input id="wr-tol" type="range" min={8} max={80} value={tolerance} onChange={e=>setTolerance(Number(e.target.value))} className="wr-range" />
            </Field>
            <Field label={t.brushSize} htmlFor="wr-brush" value={brushSize}>
              <input id="wr-brush" type="range" min={8} max={80} value={brushSize} onChange={e=>setBrushSize(Number(e.target.value))} className="wr-range" />
            </Field>
          </Fields>
        </details>
        <div className="wr-minor">
          <label className="ss-file ss-secondary">{t.replacePhoto}{upload}</label>
          <button type="button" className="ss-secondary" onClick={startOver} disabled={exporting}>{t.reset}</button>
        </div>
        <div className="wr-export">
          {scaledSize ? (
            <p className="wr-note" data-role="local-png-size" role="status" style={{ marginBottom: 10 }}>
              This photo was resized for local editing. Your PNG will be {scaledSize.width} × {scaledSize.height} pixels (up to {MAX_EDGE} on the longer side).
            </p>
          ) : null}
          <PrimaryAction onClick={exportPng} aria-disabled={exporting}>{exporting ? t.exportWorking : t.exportPng}</PrimaryAction>
          {saved ? <p className="wr-note" role="status">{t.statusExported}</p> : null}
          {issue ? <p className="wr-error" role="alert">{issue}</p> : null}
        </div>
      </div> : null}
    </ToolFrame>
  );
}

// A read-only demonstration. Never use the visitor's input as the example
// and never count a page view as a sample run, paid result or export.
export function SamplePaintPair({ src }: { src: string }) {
  const photo = useRef<HTMLImageElement>(null);
  const painted = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const image = photo.current;
    if (!image) return;
    let disposed = false;
    image.decode().then(() => {
      const canvas = painted.current;
      if (disposed || !canvas) return;
      const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
      const width = canvas.width = Math.round(image.naturalWidth * scale);
      const height = canvas.height = Math.round(image.naturalHeight * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("canvas");
      ctx.drawImage(image, 0, 0, width, height);
      const frame: Frame = {
        source: ctx.getImageData(0, 0, width, height),
        output: ctx.createImageData(width, height),
        mask: new Uint8Array(width * height),
      };
      fill(frame, {x: Math.floor(width * 0.55), y: Math.floor(height * 0.32)}, 32);
      if (tint(frame, PALETTE[2].hex) < width * height * 0.01) throw new Error("no wall");
      show(canvas, frame, 100);
      setState("ready");
    }).catch(() => { if (!disposed) setState("error"); });
    return () => { disposed = true; };
  }, [src]);

  if (state === "error") return null;
  return (
    <section className="rr-sample" aria-labelledby="rr-sample-title" data-pair={state}>
      <h2 id="rr-sample-title">One wall, two colors</h2>
      <div className="rr-pair">
        <figure>
          <img ref={photo} src={src} alt="Original sample room with a neutral back wall" width="960" height="640" decoding="async" />
          <figcaption>Before</figcaption>
        </figure>
        <figure>
          <canvas ref={painted} role="img" aria-label="The same room with the back wall painted deep teal" />
          <figcaption>After · {PALETTE[2].name}</figcaption>
        </figure>
      </div>
    </section>
  );
}
