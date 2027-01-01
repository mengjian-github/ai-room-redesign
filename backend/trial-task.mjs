// Server-only production measurement: `trial_task` rows in shipsite_events.
//
// Policy (fixed project prj_4f5313d1-014 only):
//  - One row per logical job, written at final task settlement on the Worker.
//  - Row id: "evs_" + first 16 lowercase hex of SHA-256 of the UTF-8 JSON
//    array ["trial_task", projectId, stableJobId]. INSERT OR IGNORE keeps a
//    retry or replay from creating a second row for the same job.
//  - access/outcome/cost come only from the server's own reservation and
//    delivery evidence (never inferred from a lane, page claim, price or the
//    current plan). Unknowns stay null.
//  - Owner jobs, samples, probes and tests are never recorded; a caller's
//    consent / opt-out signal wins.
//  - No HTTP route exposes this: /api/_site/events rejects `trial_task` from
//    browsers, and this module is imported only by server-side settlement
//    code (or server-side tests with a mock DB).

export const TRIAL_TASK_PROJECT_ID = "prj_4f5313d1-014";
export const TRIAL_TASK_NAME = "trial_task";

// Never record these logical jobs: owner work, samples, probes and tests.
const EXCLUDED_KINDS = new Set(["owner", "sample", "probe", "test"]);

function toHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(digest);
}

/** evs_ + first 16 lowercase hex of SHA-256(JSON ["trial_task", projectId, stableJobId]). */
export async function trialTaskId(projectId, stableJobId) {
  if (projectId !== TRIAL_TASK_PROJECT_ID) throw new Error("trial_task_project_mismatch");
  if (typeof stableJobId !== "string" || !stableJobId) throw new Error("trial_task_job_required");
  const hex = await sha256Hex(JSON.stringify([TRIAL_TASK_NAME, projectId, stableJobId]));
  return "evs_" + hex.slice(0, 16);
}

/** Actual USD amount to integer millionths; unknown/invalid stays null. */
export function usdToMicros(usd) {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return null;
  return Math.round(usd * 1_000_000);
}

function intOrNull(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function isoOrNull(value) {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

/**
 * Normalize the server's settlement evidence into the stored props. Only
 * explicit server evidence is kept; everything unknown becomes null.
 */
export function trialTaskProps(job, projectId = TRIAL_TASK_PROJECT_ID) {
  if (projectId !== TRIAL_TASK_PROJECT_ID) throw new Error("trial_task_project_mismatch");
  // access: "free" | "paid" only from the actual entitlement reserved
  // (including packs); anything else is unknown.
  const access = job?.access === "free" || job?.access === "paid" ? job.access : null;
  // outcome: ok only for a usable delivery, error for a settled non-delivery,
  // null when delivery was not established.
  const outcome =
    job?.usableDelivery === true ? "ok" : job?.usableDelivery === false ? "error" : null;
  const costMicros =
    job?.costMicros != null ? intOrNull(job.costMicros) : intOrNull(job?.costUsd != null ? usdToMicros(job.costUsd) : null);
  const allowanceFreeLimit = intOrNull(job?.allowanceFreeLimit);
  // hit: 1 once per account reaching the free 30-day limit, 0 otherwise,
  // null when the account allowance state is not known.
  const hit =
    typeof job?.freeLimitReached === "boolean" ? (job.freeLimitReached ? 1 : 0) : null;
  // covered_from: ISO timestamp only while continuous complete measurement
  // under this policy covers the job; otherwise null.
  const coveredFrom = isoOrNull(job?.coveredFrom);
  return {
    project_id: projectId,
    job_id: String(job?.stableJobId ?? job?.jobId ?? ""),
    access,
    outcome,
    cost_micros: costMicros,
    allowance_free_limit: allowanceFreeLimit,
    hit,
    covered_from: coveredFrom,
  };
}

/**
 * Write one server-only trial_task row for a settled logical job.
 * Returns { recorded, id, reason? }; excluded jobs write nothing.
 *
 * Call this only where the Worker has reliable settlement evidence: the job
 * actually ran server-side and its reservation/delivery/cost were observed
 * there. Browser-reported completion is not settlement evidence.
 */
export async function recordTrialTask(env, job) {
  const DB = env?.DB;
  if (!DB) return { recorded: false, id: null, reason: "storage_unavailable" };
  const projectId = env?.SHIPSITE_PROJECT_ID || TRIAL_TASK_PROJECT_ID;
  if (projectId !== TRIAL_TASK_PROJECT_ID) throw new Error("trial_task_project_mismatch");

  // Exclusions: owner, samples, probes, tests; and visitor consent/opt-out.
  const kind = typeof job?.kind === "string" ? job.kind.toLowerCase() : "visitor";
  if (EXCLUDED_KINDS.has(kind) || kind !== "visitor") {
    return { recorded: false, id: null, reason: "excluded" };
  }
  if (job?.optedOut === true || job?.consent === false) {
    return { recorded: false, id: null, reason: "consent" };
  }

  const stableJobId = typeof job?.stableJobId === "string" ? job.stableJobId : "";
  if (!stableJobId) throw new Error("trial_task_job_required");
  const id = await trialTaskId(projectId, stableJobId);
  const props = trialTaskProps({ ...job, stableJobId }, projectId);
  const createdAt = isoOrNull(job?.settledAt) ?? new Date().toISOString();
  const path = typeof job?.path === "string" && job.path ? job.path.slice(0, 200) : null;

  const result = await DB.prepare(
    "INSERT OR IGNORE INTO shipsite_events (id, name, path, props, created_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(id, TRIAL_TASK_NAME, path, JSON.stringify(props), createdAt)
    .run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  return { recorded: changes > 0, id, reason: changes > 0 ? undefined : "duplicate" };
}
