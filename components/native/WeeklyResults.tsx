"use client";

// Beside the offer: the honest, live count of restyle results recorded in the
// last 7 days, read from the site's own event store. Zero shows as zero —
// never an invented review, user count or refund promise.
import { useEffect, useState } from "react";

export default function WeeklyResults() {
  const [results, setResults] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/results/week")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { results?: number }) => {
        if (alive && typeof data.results === "number") setResults(data.results);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return (
    <p className="rr-plan-terms">
      {results === null
        ? "Restyle results in the last 7 days: loading…"
        : `Restyle results in the last 7 days: ${results}`}
    </p>
  );
}
