import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  TRIAL_TASK_PROJECT_ID,
  trialTaskId,
  trialTaskProps,
  recordTrialTask,
  usdToMicros,
} from '../backend/trial-task.mjs';
import { handleApi } from '../backend/api.mjs';

const PROJECT = 'prj_4f5313d1-014';

function mockEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('migrations/0001_init.sql', 'utf8'));
  const prepared = [];
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      prepared.push(sql);
      return { bind: (...args) => ({ run: () => stmt.run(...args), first: () => stmt.get(...args) }) };
    },
  };
  return { env: { DB, SHIPSITE_PROJECT_ID: PROJECT }, db, prepared };
}

const rows = (db) => db.prepare("SELECT * FROM shipsite_events WHERE name = 'trial_task' ORDER BY id").all();

test('id derivation matches evs_ + first 16 hex of SHA-256(JSON array)', async () => {
  const expected = 'evs_' + createHash('sha256')
    .update(JSON.stringify(['trial_task', PROJECT, 'job-123']))
    .digest('hex')
    .slice(0, 16);
  assert.equal(await trialTaskId(PROJECT, 'job-123'), expected);
  await assert.rejects(() => trialTaskId('prj_other', 'job-123'), /project_mismatch/);
  await assert.rejects(() => trialTaskId(PROJECT, ''), /job_required/);
});

test('free job, paid job (incl. pack reservation), failure, and replay', async () => {
  const { env, db } = mockEnv();

  const free = await recordTrialTask(env, {
    kind: 'visitor',
    stableJobId: 'free-1',
    access: 'free',
    usableDelivery: true,
    costMicros: 0,
    allowanceFreeLimit: 3,
    freeLimitReached: false,
    coveredFrom: '2026-12-31T00:00:00Z',
    path: '/api/restyle',
    settledAt: '2026-12-31T01:00:00.000Z',
  });
  assert.equal(free.recorded, true);

  const paid = await recordTrialTask(env, {
    kind: 'visitor',
    stableJobId: 'paid-1',
    access: 'paid',
    usableDelivery: true,
    costMicros: 43125, // includes retries
    allowanceFreeLimit: 3,
    freeLimitReached: true,
    coveredFrom: '2026-12-31T00:00:00Z',
    settledAt: '2026-12-31T02:00:00.000Z',
  });
  assert.equal(paid.recorded, true);

  const failed = await recordTrialTask(env, {
    kind: 'visitor',
    stableJobId: 'err-1',
    access: 'paid',
    usableDelivery: false,
    costMicros: 12345,
    settledAt: '2026-12-31T03:00:00.000Z',
  });
  assert.equal(failed.recorded, true);

  // Replay of the same logical job: INSERT OR IGNORE keeps exactly one row.
  const replay = await recordTrialTask(env, {
    kind: 'visitor',
    stableJobId: 'paid-1',
    access: 'paid',
    usableDelivery: true,
    costMicros: 43125,
    settledAt: '2026-12-31T04:00:00.000Z',
  });
  assert.equal(replay.recorded, false);
  assert.equal(replay.reason, 'duplicate');
  assert.equal(replay.id, paid.id);

  const all = rows(db);
  assert.equal(all.length, 3);
  const byId = Object.fromEntries(all.map((r) => [r.id, JSON.parse(r.props)]));

  assert.deepEqual(byId[free.id], {
    project_id: PROJECT,
    job_id: 'free-1',
    access: 'free',
    outcome: 'ok',
    cost_micros: 0,
    allowance_free_limit: 3,
    hit: 0,
    covered_from: '2026-12-31T00:00:00.000Z',
  });
  assert.equal(byId[paid.id].access, 'paid');
  assert.equal(byId[paid.id].outcome, 'ok');
  assert.equal(byId[paid.id].cost_micros, 43125);
  assert.equal(byId[paid.id].hit, 1);
  assert.equal(byId[failed.id].outcome, 'error');
  // paid-1 row must be the first settlement's evidence, not the replay's.
  assert.equal(all.find((r) => r.id === paid.id).created_at, '2026-12-31T02:00:00.000Z');
});

test('unknowns stay null and are never inferred', async () => {
  assert.deepEqual(trialTaskProps({ stableJobId: 'j' }), {
    project_id: PROJECT,
    job_id: 'j',
    access: null,
    outcome: null,
    cost_micros: null,
    allowance_free_limit: null,
    hit: null,
    covered_from: null,
  });
  // An arbitrary lane/plan-like value is not access evidence.
  assert.equal(trialTaskProps({ access: 'plan_pro', stableJobId: 'j' }).access, null);
  // A price is not a cost: only observed costUsd/costMicros counts.
  assert.equal(usdToMicros(0.043125), 43125);
  assert.equal(usdToMicros(-1), null);
  assert.equal(usdToMicros(NaN), null);
  assert.equal(trialTaskProps({ costUsd: 0.043125, stableJobId: 'j' }).cost_micros, 43125);
});

test('excluded jobs, opt-out, and wrong project never write', async () => {
  const { env, db } = mockEnv();
  for (const kind of ['owner', 'sample', 'probe', 'test', 'other']) {
    const r = await recordTrialTask(env, { kind, stableJobId: 'x-' + kind, usableDelivery: true });
    assert.equal(r.recorded, false, kind);
    assert.equal(r.reason, 'excluded');
  }
  const opted = await recordTrialTask(env, { kind: 'visitor', optedOut: true, stableJobId: 'o1' });
  assert.equal(opted.recorded, false);
  assert.equal(opted.reason, 'consent');
  const noConsent = await recordTrialTask(env, { kind: 'visitor', consent: false, stableJobId: 'o2' });
  assert.equal(noConsent.recorded, false);
  await assert.rejects(
    () => recordTrialTask({ ...env, SHIPSITE_PROJECT_ID: 'prj_other' }, { stableJobId: 'z' }),
    /project_mismatch/
  );
  assert.equal(rows(db).length, 0);
});

test('browser trial_task is rejected by /api/_site/events; normal event still lands', async () => {
  const { env, db } = mockEnv();
  const post = (body) => handleApi(
    new Request('https://ai-room-redesign.com/api/_site/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://ai-room-redesign.com' },
      body: JSON.stringify(body),
    }),
    env,
    {}
  );
  const denied = await post({ name: 'trial_task', path: '/', props: { access: 'paid', outcome: 'ok' } });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'forbidden_event');
  assert.equal(rows(db).length, 0);

  const ok = await post({ name: 'task_complete', path: '/', props: { tool: 'wall-recolor', status: 'ok' } });
  assert.equal(ok.status, 200);
  const counts = db.prepare("SELECT COUNT(*) AS n FROM shipsite_events WHERE name = 'task_complete'").get();
  assert.equal(counts.n, 1);
});
