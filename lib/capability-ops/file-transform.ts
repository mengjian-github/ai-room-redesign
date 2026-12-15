import {
  formatBytes,
  paramList,
  paramNumber,
  paramString,
  type CapabilityResult,
  type CapabilityRunContext,
  type CapabilityValue,
} from "../capability-runtime";

// Decodes a file the browser can already read and re-encodes it to the target
// format the contract asks for. The bytes never leave the tab: decoding uses
// createImageBitmap and encoding uses a canvas, both entirely local.
//
// Nothing here is specific to a source or target format: every pair the browser
// can decode and encode is the same code path with different parameters.

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let index = start; index < Math.min(bytes.length, start + length); index += 1) {
    out += String.fromCharCode(bytes[index]);
  }
  return out;
}

// Some containers hold multiple frames. Re-encoding one produces a single
// image, silently discarding the rest, so the contract can name chunk markers
// that must cause an honest refusal instead.
function containerProblem(
  head: Uint8Array,
  signature: string,
  rejectChunks: string[],
): { message: string; detail: string } | null {
  const ascii = readAscii(head, 0, head.length);
  if (signature && !ascii.startsWith(signature.slice(0, 4))) {
    return {
      message: "That file is not the expected format.",
      detail: `The file does not start with the ${signature} container signature.`,
    };
  }
  if (signature.length > 4 && !ascii.slice(0, 32).includes(signature.slice(4))) {
    return {
      message: "That file is not the expected format.",
      detail: `The ${signature} container marker is missing from the file header.`,
    };
  }
  for (const chunk of rejectChunks) {
    if (ascii.includes(chunk)) {
      return {
        message: "That file holds more than one frame.",
        detail: `The ${chunk} marker means this file is animated or multi-frame. Converting it would keep only the first frame.`,
      };
    }
  }
  return null;
}

function hasTransparency(context: CanvasRenderingContext2D, width: number, height: number): boolean {
  const data = context.getImageData(0, 0, width, height).data;
  // Sampling with a stride keeps large images fast while still finding alpha.
  const stride = Math.max(4, Math.floor(data.length / 40_000) * 4);
  for (let index = 3; index < data.length; index += stride) {
    if (data[index] < 255) return true;
  }
  return false;
}

export async function run(
  values: Record<string, CapabilityValue>,
  context: CapabilityRunContext,
): Promise<CapabilityResult> {
  const file = Object.values(values).find((value): value is File => value instanceof File);
  if (!file) return { status: "empty", message: "Choose a file to convert." };

  const targetMimeType = paramString(context.params, "targetMimeType", "image/png");
  const targetExtension = paramString(context.params, "targetExtension", targetMimeType.split("/")[1] || "bin");
  const maxBytes = paramNumber(context.params, "maxInputBytes", 25 * 1024 * 1024);
  const accept = paramList(context.params, "acceptMimeTypes");
  const rejectChunks = paramList(context.params, "rejectChunks");
  const signature = paramString(context.params, "containerSignature");
  const quality = paramNumber(context.params, "quality", 0.92);

  if (file.size > maxBytes) {
    return {
      status: "error",
      message: `That file is larger than ${formatBytes(maxBytes)}.`,
      detail: `The file you chose is ${formatBytes(file.size)}.`,
    };
  }
  if (accept.length && file.type && !accept.some((entry) => entry === file.type || file.name.toLowerCase().endsWith(entry))) {
    return {
      status: "error",
      message: "That file type is not accepted here.",
      detail: `This converter reads ${accept.join(", ")}. The file reports ${file.type || "an unknown type"}.`,
    };
  }

  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const problem = containerProblem(head, signature, rejectChunks);
  if (problem) {
    const override = paramString(context.params, "rejectMessage");
    return { status: "error", message: override || problem.message, detail: problem.detail };
  }

  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas_unavailable");
    ctx.drawImage(bitmap, 0, 0);
    const transparent = hasTransparency(ctx, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, targetMimeType, quality));
    if (typeof bitmap.close === "function") bitmap.close();
    if (!blob) throw new Error("encode_failed");
    if (blob.type !== targetMimeType) throw new Error(`unsupported_output:${blob.type || "unknown"}`);

    const stem = file.name.replace(/\.[^.]+$/, "") || "converted";
    const diagnostics = [
      { label: "Dimensions", value: `${canvas.width} × ${canvas.height} px` },
      { label: "Source", value: `${formatBytes(file.size)}${file.type ? ` · ${file.type}` : ""}` },
      { label: "Result", value: `${formatBytes(blob.size)} · ${targetMimeType}` },
      { label: "Transparency", value: transparent ? "Alpha channel present" : "Fully opaque" },
    ];
    // A lossless target legitimately grows the file. Saying so up front stops
    // the result reading as a failure.
    if (blob.size > file.size) {
      diagnostics.push({
        label: "Size change",
        value: `+${formatBytes(blob.size - file.size)} — expected when the target format is lossless`,
      });
    }
    return {
      status: "success",
      diagnostics,
      file: {
        url: URL.createObjectURL(blob),
        name: `${stem}.${targetExtension}`,
        bytes: blob.size,
        mimeType: targetMimeType,
      },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    return {
      status: "error",
      message: reason.startsWith("unsupported_output:") || reason === "encode_failed"
        ? "This browser could not create the requested output format."
        : "This browser could not decode that file.",
      detail: reason === "canvas_unavailable"
        ? "A 2D canvas context was not available in this browser."
        : reason.startsWith("unsupported_output:") || reason === "encode_failed"
          ? "No file was produced because the encoder did not return the declared MIME type."
        : "The file may be damaged, or this browser may not support decoding it.",
    };
  }
}
