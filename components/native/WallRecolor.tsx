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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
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

export default function WallRecolor({ strings: t, sampleSrc }: { strings: UiStrings; sampleSrc: string }) {
  const displayRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Immutable originals
  const baseRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>(null);
  const maskRef = useRef<Uint8Array | null>(null);
  const undoStack = useRef<Uint8Array[]>([]);
  // "used the tool" funnel step: recorded once per session (see recordUsed).
  const usedRef = useRef(false);
  const sampleRef = useRef(false);
  const objectUrlRef = useRef<string | null>(null);

  const [status, setStatus] = useState<Status>("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [hasPaint, setHasPaint] = useState(false);
  const [over, setOver] = useState(false);
  const [color, setColor] = useState(PALETTE[1].hex);
  const [brush, setBrush] = useState<"add" | "erase">("add");
  const [tolerance, setTolerance] = useState(32);
  const [brushSize, setBrushSize] = useState(24);
  const [compare, setCompare] = useState(50);
  const [exporting, setExporting] = useState(false);
  const [fileName, setFileName] = useState("");
  const [exportUrl, setExportUrl] = useState<string | null>(null);

  const painting = status === "decoding";
  const state = status === "error" ? "error" : painting ? "working" : hasPaint ? "success" : "idle";

  useEffect(() => () => { if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current); }, []);

  const drawDisplay = useCallback((fraction: number, paintColor?: string) => {
    const base = baseRef.current;
    const display = displayRef.current;
    const mask = maskRef.current;
    if (!base || !display) return;
    const { width: w, height: h } = base.canvas;
    if (display.width !== w) { display.width = w; display.height = h; }
    const ctx = display.getContext("2d");
    if (!ctx) return;
    // Painted-ness is read from the mask, not from the hasPaint state:
    // hasPaint lags by one render, so a redraw inside floodFill or a swatch
    // click would otherwise still see the old value and skip the paint.
    if (mask && maskHasPaint(mask)) {
      const src = base.ctx.getImageData(0, 0, w, h);
      const out = ctx.createImageData(w, h);
      const [cr, cg, cb] = hexToRgb(paintColor ?? color);
      for (let i = 0; i < mask.length; i++) {
        const j = i * 4;
        if (mask[i] === 255) {
          // Keep the photo's own shading: the paint colour scaled by the
          // original pixel's brightness against mid grey, slightly blended
          // with the original so texture survives.
          const lum = luminance(src.data[j], src.data[j + 1], src.data[j + 2]) / 255;
          const shade = lum * lum * 0.6 + lum * 0.55; // deepen shadows, lift midtones a little
          out.data[j] = Math.min(255, cr * shade * 0.92 + src.data[j] * 0.08);
          out.data[j + 1] = Math.min(255, cg * shade * 0.92 + src.data[j + 1] * 0.08);
          out.data[j + 2] = Math.min(255, cb * shade * 0.92 + src.data[j + 2] * 0.08);
          out.data[j + 3] = 255;
        } else {
          out.data[j] = src.data[j]; out.data[j + 1] = src.data[j + 1];
          out.data[j + 2] = src.data[j + 2]; out.data[j + 3] = 255;
        }
      }
      // Compare: the left `(100 - fraction)` of the frame shows the original,
      // so 100 = fully painted "after", 0 = the untouched photo.
      const split = Math.round(w * ((100 - fraction) / 100));
      ctx.putImageData(out, 0, 0);
      // The untouched photo goes back over the left of the frame via a
      // drawImage from an offscreen canvas: drawImage honours the clip path,
      // putImageData does not (it would overwrite the whole paint).
      const original = document.createElement("canvas");
      original.width = w;
      original.height = h;
      original.getContext("2d")?.putImageData(
        new ImageData(new Uint8ClampedArray(src.data), w, h), 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, split, h);
      ctx.clip();
      ctx.drawImage(original, 0, 0);
      ctx.restore();
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(split - 1, 0, 2, h);
    } else {
      ctx.putImageData(base.ctx.getImageData(0, 0, w, h), 0, 0);
    }
  }, [color]);

  const loadBitmap = useCallback(async (source: File | string, isSample: boolean) => {
    setErrorCode(null);
    setStatus("decoding");
    setHasPaint(false);
    setExportUrl(null);
    try {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      let url: string;
      if (typeof source === "string") {
        url = source;
      } else {
        if (!/^image\/(jpeg|png|webp)$/.test(source.type)) {
          setStatus("error"); setErrorCode("unsupported_format"); track("task-failed", { reason: "unsupported_format" });
          return;
        }
        if (source.size > 50 * 1024 * 1024) {
          setStatus("error"); setErrorCode("too_large"); track("task-failed", { reason: "too_large" });
          return;
        }
        url = URL.createObjectURL(source);
        objectUrlRef.current = url;
        setFileName(source.name);
      }
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("decode"));
        img.src = url;
      });
      const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
      const w = Math.max(1, Math.round(image.naturalWidth * scale));
      const h = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("decode");
      ctx.drawImage(image, 0, 0, w, h);
      baseRef.current = { canvas, ctx };
      maskRef.current = new Uint8Array(w * h);
      undoStack.current = [];
      setCompare(50);
      setStatus("ready");
      drawDisplay(50);
      sampleRef.current = isSample;
      track(isSample ? "sample-load" : "photo-load", { width: w, height: h });
      // "used the tool" step: a loaded own photo counts immediately; the
      // sample counts once the visitor completes a first paint.
      if (!isSample && !usedRef.current) {
        usedRef.current = true;
        track("task_start", { surface: "photo" });
      }
    } catch {
      setStatus("error"); setErrorCode("decode"); track("task-failed", { reason: "decode" });
    }
  }, [drawDisplay]);

  const repaint = useCallback(() => {
    drawDisplay(compare);
    if (hasPaint) track("color-apply", { color, pixels: maskRef.current ? countMask(maskRef.current) : 0 });
  }, [compare, drawDisplay, hasPaint, color]);

  const floodFill = useCallback((x: number, y: number) => {
    const base = baseRef.current; const mask = maskRef.current;
    if (!base || !mask) return;
    const { canvas } = base;
    const w = canvas.width, h = canvas.height;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    if (brush === "erase") {
      undoPush();
      clearBrush(x, y, mask, w, h, brushSize);
      setHasPaint(maskHasPaint(mask));
      drawDisplay(compare);
      return;
    }
    const src = base.ctx.getImageData(0, 0, w, h).data;
    const start = (y * w + x) * 4;
    const sr = src[start], sg = src[start + 1], sb = src[start + 2];
    const tol = tolerance * tolerance * 3;
    const visited = new Uint8Array(w * h);
    const queue: number[] = [y * w + x];
    undoPush();
    while (queue.length) {
      const idx = queue.pop() as number;
      if (visited[idx]) continue;
      visited[idx] = 1;
      const j = idx * 4;
      const dr = src[j] - sr, dg = src[j + 1] - sg, db = src[j + 2] - sb;
      if (dr * dr + dg * dg + db * db > tol) continue;
      mask[idx] = 255;
      const px = idx % w, py = (idx - px) / w;
      if (px > 0) queue.push(idx - 1);
      if (px < w - 1) queue.push(idx + 1);
      if (py > 0) queue.push(idx - w);
      if (py < h - 1) queue.push(idx + w);
    }
    setHasPaint(maskHasPaint(mask));
    drawDisplay(compare);
    if (sampleRef.current && !usedRef.current) {
      // First paint on the sample completes the tool's "used" step.
      usedRef.current = true;
      track("task_start", { surface: "sample" });
    }
    track("mask-confirm", { tolerance, pixels: countMask(mask) });
  }, [brush, brushSize, compare, drawDisplay, tolerance]);

  function undoPush() {
    const mask = maskRef.current;
    if (!mask) return;
    undoStack.current.push(mask.slice());
    if (undoStack.current.length > 20) undoStack.current.shift();
  }

  function clearBrush(cx: number, cy: number, mask: Uint8Array, w: number, h: number, size: number) {
    const r = size / 2;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++)
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy <= r * r) mask[y * w + x] = 0;
      }
  }

  function maskHasPaint(mask: Uint8Array): boolean {
    for (let i = 0; i < mask.length; i += 97) if (mask[i] === 255) return true;
    return mask[0] === 255;
  }
  function countMask(mask: Uint8Array): number {
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] === 255) n++;
    return n;
  }

  const onCanvasPointer = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (status !== "ready" || painting) return;
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const base = baseRef.current;
    if (!base) return;
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * base.canvas.width);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * base.canvas.height);
    floodFill(x, y);
  }, [floodFill, painting, status]);

  const onFile = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void loadBitmap(file, false);
    event.target.value = "";
  }, [loadBitmap]);

  const onDrop = useCallback((event: ReactMouseEvent | any) => {
    event.preventDefault();
    setOver(false);
    const file = (event.dataTransfer?.files as FileList | undefined)?.[0];
    if (file) void loadBitmap(file, false);
  }, [loadBitmap]);

  const undo = useCallback(() => {
    const previous = undoStack.current.pop();
    if (!previous || !maskRef.current) return;
    maskRef.current.set(previous);
    const still = maskHasPaint(maskRef.current);
    setHasPaint(still);
    drawDisplay(compare);
  }, [compare, drawDisplay]);

  const reset = useCallback(() => {
    const mask = maskRef.current;
    if (mask) mask.fill(0);
    undoStack.current = [];
    setHasPaint(false);
    setExportUrl(null);
    drawDisplay(compare);
  }, [compare, drawDisplay]);

  const exportPng = useCallback(() => {
    const base = baseRef.current;
    const display = displayRef.current;
    if (!base || !display || exporting) return;
    setExporting(true);
    track("export", { format: "png" });
    // A clean export: the painted result at full working resolution, no divider.
    const w = base.canvas.width, h = base.canvas.height;
    const keep = display.width;
    drawDisplay(100); // fully painted frame, no compare split
    display.toBlob((blob) => {
      drawDisplay(compare); // put the compare view back
      setExporting(false);
      if (!blob) { setErrorCode("export"); return; }
      if (exportUrl) URL.revokeObjectURL(exportUrl);
      const url = URL.createObjectURL(blob);
      setExportUrl(url);
      const name = (fileName.replace(/\.[a-z0-9]+$/i, "") || "room") + "-recolored.png";
      const link = document.createElement("a");
      link.href = url; link.download = name;
      document.body.appendChild(link); link.click(); link.remove();
    }, "image/png");
    void keep;
  }, [compare, drawDisplay, exportUrl, exporting, fileName]);

  const onCompareKey = (event: KeyboardEvent<HTMLInputElement>) => { event.stopPropagation(); };

  const hint = useMemo(() => {
    if (status === "idle") return t.startRecolor;
    if (status === "ready" && !hasPaint) return t.tapHint;
    return undefined;
  }, [hasPaint, status, t]);

  return (
    <ToolFrame
      id="wall-recolor"
      label={t.toolTitle}
      state={state}
      error={state === "error" ? errorCode ?? "error" : undefined}
      input={
        status === "idle" || status === "error" ? (
          <div onDragOver={(e: any) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            <Dropzone
              over={over}
              file={<input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={onFile} data-shipsite-upload="" />}
              choose={t.choosePhoto}
            >
              <p className="wr-drop-text">{t.dropHere}</p>
            </Dropzone>
          </div>
        ) : null
      }
      result={
        status !== "idle" && status !== "error" ? (
          <figure className="wr-stage" data-painted={hasPaint ? "" : undefined}>
            <canvas
              ref={displayRef}
              className="wr-canvas"
              onPointerDown={onCanvasPointer}
              aria-label={hasPaint ? t.statusExported : t.tapHint}
              role="img"
            />
            {hasPaint ? (
              <div className="wr-compare">
                <span className="wr-compare-label">{t.before}</span>
                <input
                  type="range" min={0} max={100} value={compare}
                  onChange={(e) => { const v = Number(e.target.value); setCompare(v); drawDisplay(v); }}
                  onKeyDown={onCompareKey}
                  aria-label={t.compare}
                  className="wr-compare-range"
                />
                <span className="wr-compare-label">{t.after}</span>
              </div>
            ) : null}
          </figure>
        ) : null
      }
    >
      {status === "ready" ? (
        <div className="wr-controls">
          <Fields>
            <Field label={t.colorLabel}>
              <div className="wr-swatches" role="radiogroup" aria-label={t.colorLabel}>
                {PALETTE.map((swatch) => (
                  <button
                    key={swatch.hex}
                    type="button"
                    role="radio"
                    aria-checked={color === swatch.hex}
                    className="wr-swatch"
                    style={{ background: swatch.hex }}
                    title={swatch.name}
                    aria-label={swatch.name}
                    onClick={() => { setColor(swatch.hex); if (maskRef.current && maskHasPaint(maskRef.current)) drawDisplay(compare, swatch.hex); }}
                  />
                ))}
              </div>
            </Field>
          </Fields>
          <div className="wr-actions">
            <div className="wr-toggle" role="radiogroup" aria-label={brush === "add" ? t.brushAdd : t.brushErase}>
              <button type="button" role="radio" aria-checked={brush === "add"} onClick={() => setBrush("add")} className={brush === "add" ? "wr-toggle-btn on" : "wr-toggle-btn"}>{t.brushAdd}</button>
              <button type="button" role="radio" aria-checked={brush === "erase"} onClick={() => setBrush("erase")} className={brush === "erase" ? "wr-toggle-btn on" : "wr-toggle-btn"}>{t.brushErase}</button>
            </div>
            <div className="wr-minor">
              <button type="button" className="ss-secondary" onClick={undo} disabled={undoStack.current.length === 0}>{t.undo}</button>
              <button type="button" className="ss-secondary" onClick={reset} disabled={!hasPaint}>{t.reset}</button>
            </div>
          </div>
          <div className="wr-export">
            <PrimaryAction
              onClick={exportPng}
              aria-disabled={exporting}
              hint={exporting ? t.exportWorking : undefined}
            >
              {exporting ? t.exportWorking : t.exportPng}
            </PrimaryAction>
            {exportUrl ? <p className="wr-note" role="status">{t.statusExported}</p> : null}
          </div>
        </div>
      ) : null}
      {status === "idle" || status === "error" ? (
        <div className="wr-start">
          <button type="button" className="ss-secondary" onClick={() => void loadBitmap(sampleSrc, true)}>{t.trySample}</button>
          {errorCode ? <p className="wr-error" role="alert">{errorCode === "too_large" ? formatMessage(t.errorTooLarge, { limit: "50 MB" }) : errorCode === "unsupported_format" ? t.errorType : t.errorDecode}</p> : null}
        </div>
      ) : null}
      {status === "ready" ? (
        <details className="wr-more">
          <summary>More options</summary>
          <Fields>
            <Field label="Edge tolerance" htmlFor="wr-tol" value={tolerance}>
              <input id="wr-tol" type="range" min={8} max={80} value={tolerance}
                onChange={(e) => setTolerance(Number(e.target.value))} className="wr-range" />
            </Field>
            <Field label="Eraser size" htmlFor="wr-brush" value={brushSize}>
              <input id="wr-brush" type="range" min={8} max={80} value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))} className="wr-range" />
            </Field>
          </Fields>
        </details>
      ) : null}
    </ToolFrame>
  );
}
