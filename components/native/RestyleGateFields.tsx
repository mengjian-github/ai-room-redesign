"use client";

import { useRef, useState } from "react";

const STYLES = ["Modern", "Scandinavian", "Japandi", "Boho", "Industrial", "Mid-century modern"];

/**
 * The declared restyling surface stays inspectable during the free-first
 * launch. Photos remain local: selecting one never uploads it, and the
 * unavailable generation action is explicitly disabled rather than pretending
 * to run a paid service.
 */
export default function RestyleGateFields({ sampleSrc }: { sampleSrc: string }) {
  const photoRef = useRef<HTMLInputElement>(null);
  const [photoName, setPhotoName] = useState("");
  const [style, setStyle] = useState("modern");
  const [sampleState, setSampleState] = useState("");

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

  return (
    <div className="rr-restyle-gate">
      <div className="rr-restyle-fields" role="group" aria-label="AI room restyling inputs">
        <label htmlFor="restyle-photo">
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
        <button type="button" className="rr-button" data-shipsite-example onClick={loadSample}>
          Try a sample room
        </button>
        <button
          type="button"
          className="rr-button rr-button-primary"
          disabled
          data-tool-blocker="payments_not_ready"
          aria-describedby="restyle-availability"
        >
          Generate restyled room
        </button>
      </div>
      <small data-shipsite-example-credit>Sample room provided with this site.</small>
      <p id="restyle-availability" className="rr-restyle-availability">
        Generation is coming soon. Your photo stays on this device; no account or payment is required to use the free wall color editor.
      </p>
    </div>
  );
}
