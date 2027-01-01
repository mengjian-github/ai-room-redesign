"use client";

import { useRef, useState } from "react";

const STYLES = ["Modern", "Scandinavian", "Japandi", "Boho", "Industrial", "Mid-century modern"];
const PAID_PLANS = new Set(["restyle", "restyle-annual", "studio", "studio-annual", "day-pass"]);

type GateState = "idle" | "checking" | "error";

function hasPaidEntitlement(account: unknown): boolean {
  if (!account || typeof account !== "object") return false;
  const data = account as Record<string, unknown>;
  return data.signedIn === true
    && data.subscription === true
    && typeof data.plan === "string"
    && PAID_PLANS.has(data.plan);
}

/**
 * The declared restyling surface stays inspectable during the free-first
 * launch. Photos remain local until a signed-in paid entitlement is verified.
 * The gate never reports a generation that the unavailable service did not run.
 */
export default function RestyleGateFields({ sampleSrc }: { sampleSrc: string }) {
  const photoRef = useRef<HTMLInputElement>(null);
  const [photoName, setPhotoName] = useState("");
  const [style, setStyle] = useState("modern");
  const [sampleState, setSampleState] = useState("");
  const [sampleGateState, setSampleGateState] = useState<GateState>("idle");
  const [gateMessage, setGateMessage] = useState(
    "Sign in with Google and an active Restyle, Studio or 24-Hour Pass plan to use AI room restyling when it becomes available. Your photo stays on this device.",
  );

  const selectedStyle = STYLES.find((item) => item.toLowerCase() === style) ?? style;

  async function loadSample() {
    setSampleState("Loading the sample room…");
    try {
      const response = await fetch(sampleSrc);
      if (!response.ok) throw new Error("sample unavailable");
      const blob = await response.blob();
      const file = new File([blob], "sample-room.png", { type: blob.type || "image/png" });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      if (photoRef.current) photoRef.current.files = transfer.files;
      setPhotoName(file.name);
      setStyle("modern");
      setSampleState("Sample room selected. It has not been uploaded.");
    } catch {
      setSampleState("The sample could not be loaded. Choose your own room photo instead.");
    }
  }

  async function checkRestyleGate() {
    setSampleGateState("checking");
    setGateMessage("Checking your sign-in and plan entitlement…");

    let entitled = false;
    try {
      const response = await fetch("/api/auth/me", {
        credentials: "same-origin",
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      entitled = response.ok && hasPaidEntitlement(await response.json());
    } catch {
      entitled = false;
    }

    if (!entitled) {
      setSampleGateState("error");
      setGateMessage(
        `Sign in with Google and an active Restyle, Studio or 24-Hour Pass plan to restyle this room in ${selectedStyle} style. Your photo stays on this device.`,
      );
      return;
    }

    setSampleGateState("error");
    setGateMessage(
      `Your paid entitlement is verified, but full-room generation is not yet available. No ${selectedStyle} restyle was generated, and your photo stays on this device.`,
    );
  }

  return (
    <div
      className="rr-restyle-gate"
      data-capability="ai-room-restyling"
      data-operation="image-generation"
      data-state={sampleGateState}
    >
      <div className="rr-restyle-fields" role="group" aria-label="AI room restyling inputs">
        <label htmlFor="restyle-photo" style={{ position: "relative", minInlineSize: 0 }}>
          Room photo
          <input
            ref={photoRef}
            id="restyle-photo"
            name="photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            data-tool-input="photo"
            onChange={(event) => {
              setPhotoName(event.currentTarget.files?.[0]?.name ?? "");
              setSampleState("");
            }}
          />
        </label>
        <label htmlFor="restyle-style">
          Style
          <select
            id="restyle-style"
            name="style"
            data-tool-input="style"
            value={style}
            onChange={(event) => setStyle(event.currentTarget.value)}
          >
            {STYLES.map((item) => (
              <option key={item} value={item.toLowerCase()}>{item}</option>
            ))}
          </select>
        </label>
      </div>
      <p className="rr-restyle-selection" aria-live="polite">
        {photoName ? `Selected on this device: ${photoName}` : "No room photo selected."} {sampleState}
      </p>
      <div className="rr-button-row">
        <button type="button" className="rr-text-action" data-shipsite-example onClick={loadSample}>
          Try a sample room
        </button>
        <button
          type="button"
          className="rr-button rr-button-primary"
          data-jtbd-action="restyle-gate"
          aria-describedby="restyle-availability"
          disabled={sampleGateState === "checking"}
          onClick={checkRestyleGate}
        >
          {sampleGateState === "checking" ? "Checking plan…" : "Generate restyled room"}
        </button>
      </div>
      <small data-shipsite-example-credit>Sample room provided with this site.</small>
      <p
        id="restyle-availability"
        className="rr-restyle-availability"
        data-tool-output
        data-state={sampleGateState === "error" ? "result" : sampleGateState}
        aria-live="polite"
      >
        {gateMessage}
      </p>
    </div>
  );
}
