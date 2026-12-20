// Diagrams drawn in code: the visual anchor for the two sections whose copy
// runs long enough that a reader scanning the page needs something to land on.
// Each shows only what the section beside it says — no stock imagery.

/** The mask boundary the free editor honours: only the wall you confirm changes. */
export function MaskDiagram() {
  return (
    <figure className="ss-diagram">
      <svg
        viewBox="0 0 640 220"
        role="img"
        aria-label="A room photo where a single wall is highlighted as the confirmed mask; the rest of the photo keeps its original colour."
      >
        <rect x="14" y="14" width="612" height="192" rx="14" fill="var(--surface-alt)" stroke="var(--line)" strokeWidth="2" />
        <rect x="252" y="14" width="146" height="192" fill="var(--accent)" fillOpacity="0.16" stroke="var(--accent)" strokeWidth="3" />
        <path d="M308 92 l16 16 l32 -38" fill="none" stroke="var(--accent-deep)" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
        <text x="325" y="168" textAnchor="middle" fontSize="17" fontWeight="700" fill="var(--accent-deep)">Confirmed</text>
        <text x="133" y="114" textAnchor="middle" fontSize="15" fill="var(--text-muted)">Left unchanged</text>
        <text x="512" y="114" textAnchor="middle" fontSize="15" fill="var(--text-muted)">Left unchanged</text>
      </svg>
      <figcaption>Only the wall you confirm changes colour; the rest of the photo is untouched.</figcaption>
    </figure>
  );
}

/** What a clear support message names, in the order the copy asks for it. */
export function WriteFlowDiagram() {
  const steps = [
    ["What you", "were doing"],
    ["What you tapped", "and picked"],
    ["What you", "expected"],
  ];
  return (
    <figure className="ss-diagram">
      <svg
        viewBox="0 0 640 150"
        role="img"
        aria-label="Three things a clear message names: what you were doing, what you tapped and picked, and what you expected."
      >
        <defs>
          <marker id="rr-arrow" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">
            <path d="M0 0 L9 4.5 L0 9 Z" fill="var(--accent)" />
          </marker>
        </defs>
        {steps.map((lines, i) => {
          const x = 8 + i * 212;
          return (
            <g key={i}>
              <rect x={x} y="24" width="196" height="96" rx="14" fill="var(--surface)" stroke="var(--accent)" strokeWidth="2" />
              <text x={x + 98} y="66" textAnchor="middle" fontSize="16" fontWeight="650" fill="var(--text)">
                <tspan x={x + 98} dy="0">{lines[0]}</tspan>
                <tspan x={x + 98} dy="22">{lines[1]}</tspan>
              </text>
              {i < 2 ? <path d={`M${x + 200} 72 h8`} stroke="var(--accent)" strokeWidth="3" markerEnd="url(#rr-arrow)" /> : null}
            </g>
          );
        })}
      </svg>
      <figcaption>A message that names all three is the one that gets a useful reply.</figcaption>
    </figure>
  );
}
