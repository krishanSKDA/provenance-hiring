import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { store } from './src/store.js';
import { analyzeHistory, isValidTimezone } from './src/signals.js';
import { checkOwnership, GitHubError } from './src/github.js';
import { generateTask, publicTask } from './src/taskgen.js';
import { gradeSubmission } from './src/grader.js';
import { computeTrust } from './src/trust.js';
import { buildIcs, badgeSvg, notifyAts } from './src/integrations.js';
import { llmStatus } from './src/llm.js';
import { generateRecall, publicQuestion, GRACE_MS } from './src/recall.js';
import { DEMO, DEMO_PRESETS, isDemoAccount, demoPublishGist } from './src/demo.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DUPLICATE_WINDOW_MS = 10000;
const LOGIN_RE =/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(here, 'public')));

const jobs = new Map();

const links = (id) => ({
  candidateUrl: `${BASE_URL}/c/${id}`,
  reportUrl: `${BASE_URL}/r/${id}`,
  inviteUrl: `${BASE_URL}/api/verifications/${id}/invite.ics`,
  badgeUrl: `${BASE_URL}/badge/${id}.svg`,
  atsUrl: `${BASE_URL}/api/verifications/${id}/report`,
});

function runHistory(v) {
  const job = analyzeHistory(v.candidate.githubLogin, v.candidate.claimedTimezone)
    .then((history) => store.update(v.id, { history }))
    .catch((err) => store.update(v.id, { history: { error: err.message, signals: [] } }));
  jobs.set(`${v.id}:history`, job);
  return job;
}

function runTaskGen(id) {
  const key = `${id}:task`;
  const existing = store.get(id)?.task;
  if (existing) return Promise.resolve(existing);
  if (jobs.has(key)) return jobs.get(key);
  const job = generateTask(store.get(id)).then(async (task) => {
    // The recall round reuses the task's repository; a failure here never blocks the live task.
    const recall = await generateRecall(store.get(id), task).catch((err) => {
      console.warn(`[recall] ${id}:`, err.message);
      return { skipped: true, reason: `Could not build recall questions: ${err.message}`, questions: [] };
    });
    store.update(id, { task, recall });
    return task;
  });
  job.catch((err) => {
    console.warn(`[task] ${id}:`, err.message);
    jobs.delete(key); // allow a retry
  });
  jobs.set(key, job);
  return job;
}

const load = (req, res) => {
  const v = store.get(req.params.id);
  if (!v) res.status(404).json({ error: 'Verification not found' });
  return v;
};

const errorStatus = (err) => (err instanceof GitHubError ? (err.status === 404 ? 404 : 502) : 500);

// ---------- Recruiter API ----------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    llm: llmStatus(),
    githubToken: Boolean(process.env.GITHUB_TOKEN),
    atsWebhook: Boolean(process.env.ATS_WEBHOOK_URL),
    demo: DEMO ? { presets: DEMO_PRESETS } : null,
  });
});

// ---------- Demo mode ----------
if (DEMO) {
  // Stands in for the candidate creating a gist on github.com; the normal ownership check then finds it.
  app.post('/api/demo/publish-gist/:id', (req, res) => {
    const v = store.get(req.params.id);
    if (!v || !isDemoAccount(v.candidate.githubLogin)) return res.status(404).json({ error: 'Only available for demo accounts.' });
    demoPublishGist(v.candidate.githubLogin, v.token);
    res.json({ ok: true });
  });
  app.post('/api/demo/reset', (_req, res) => {
    jobs.clear();
    res.json({ deleted: store.clear() });
  });
}

app.post('/api/verifications', (req, res) => {
  const { candidateName, candidateEmail, githubLogin, role, claimedTimezone, interviewAt } = req.body ?? {};
  const name = String(candidateName ?? '').trim();
  const login = String(githubLogin ?? '').trim().replace(/^@/, '');
  if (!name || name.length > 100) return res.status(400).json({ error: 'Candidate name is required.' });
  if (!LOGIN_RE.test(login)) return res.status(400).json({ error: 'A valid GitHub username is required.' });
  if (claimedTimezone && !isValidTimezone(claimedTimezone)) return res.status(400).json({ error: 'Unknown timezone. Use an IANA name such as America/New_York.' });

  const candidate = {
    name,
    email: String(candidateEmail ?? '').trim().slice(0, 200) || null,
    githubLogin: login,
    role: String(role ?? '').trim().slice(0, 120) || null,
    claimedTimezone: claimedTimezone || null,
    interviewAt: interviewAt || null,
  };

  // A repeated submit (double-click, retry on a slow network) returns the link just created.
  // Creating a second verification for the same person later on still works.
  const same = JSON.stringify({ ...candidate, githubLogin: login.toLowerCase() });
  const recent = store.list().find(
    (x) => Date.now() - new Date(x.createdAt).getTime() < DUPLICATE_WINDOW_MS &&
      JSON.stringify({ ...x.candidate, githubLogin: x.candidate.githubLogin.toLowerCase() }) === same,
  );
  if (recent) return res.status(200).json({ id: recent.id, duplicate: true, ...links(recent.id) });

  const id = crypto.randomBytes(6).toString('base64url');
  const v = store.put({
    id,
    token: `provenance-${crypto.randomBytes(5).toString('hex')}`,
    status: 'invited',
    createdAt: new Date().toISOString(),
    candidate,
  });
  runHistory(v);
  res.status(201).json({ id, ...links(id) });
});

// Candidate list with search, filters and pagination, newest first.
// ?q= searches name, GitHub username, role and email; ?stage= waiting|in_progress|finished;
// ?result= Verified|Needs review|High risk|Provisional; ?page= and ?pageSize= (max 50).
const STAGE = { invited: 'waiting', identity_checked: 'in_progress', in_progress: 'in_progress', grading: 'in_progress', completed: 'finished' };
const RESULTS = ['Verified', 'Needs review', 'High risk', 'Provisional'];
const int = (x, fallback) => (Number.isInteger(Number(x)) && Number(x) > 0 ? Number(x) : fallback);

app.get('/api/verifications', (req, res) => {
  const q = String(req.query.q ?? '').trim().toLowerCase().slice(0, 100);
  const stage = Object.values(STAGE).includes(req.query.stage) ? req.query.stage : null;
  const result = RESULTS.includes(req.query.result) ? req.query.result : null;
  const pageSize = Math.min(50, int(req.query.pageSize, 10));

  let rows = store.list().map((v) => {
    const t = computeTrust(v);
    return { id: v.id, status: v.status, stage: STAGE[v.status] ?? 'in_progress', createdAt: v.createdAt, candidate: v.candidate, score: t.score, band: t.band, complete: t.complete, ...links(v.id) };
  });
  const totalAll = rows.length;
  if (q) {
    const c = (r) => [r.candidate.name, r.candidate.githubLogin, r.candidate.role, r.candidate.email];
    rows = rows.filter((r) => c(r).some((s) => s?.toLowerCase().includes(q)));
  }
  if (stage) rows = rows.filter((r) => r.stage === stage);
  // Counts per result for the filter buttons, after search and stage but before the result filter.
  const counts = Object.fromEntries(RESULTS.map((b) => [b, rows.filter((r) => r.band === b).length]));
  counts.all = rows.length;
  if (result) rows = rows.filter((r) => r.band === result);

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pages, int(req.query.page, 1));
  res.json({ items: rows.slice((page - 1) * pageSize, page * pageSize), total, totalAll, page, pages, pageSize, counts });
});

app.get('/api/verifications/:id/report', (req, res) => {
  const v = load(req, res);
  if (!v) return;
  const { token, ...rest } = v;
  res.json({ ...rest, demoAccount: isDemoAccount(v.candidate.githubLogin), trust: computeTrust(v), links: links(v.id), privacy: 'No camera, microphone, face or voice data is collected. Session telemetry is stored as aggregate counts only.' });
});

app.post('/api/verifications/:id/reanalyze', async (req, res) => {
  const v = load(req, res);
  if (!v) return;
  await runHistory(v);
  res.json({ ok: true });
});

// Data retention: one call removes everything held about the candidate.
app.delete('/api/verifications/:id', (req, res) => {
  res.json({ deleted: store.remove(req.params.id) });
});

app.get('/api/verifications/:id/invite.ics', (req, res) => {
  const v = load(req, res);
  if (!v) return;
  const l = links(v.id);
  res.type('text/calendar').attachment(`interview-${v.id}.ics`).send(
    buildIcs({ id: v.id, candidateName: v.candidate.name, role: v.candidate.role, interviewAt: v.candidate.interviewAt, candidateUrl: l.candidateUrl, reportUrl: l.reportUrl }),
  );
});

app.get('/badge/:id.svg', (req, res) => {
  const v = store.get(req.params.id);
  res.type('image/svg+xml').set('Cache-Control', 'no-cache').send(badgeSvg(v ? computeTrust(v) : null));
});

// ---------- Candidate API ----------

app.get('/api/verifications/:id/candidate', (req, res) => {
  const v = load(req, res);
  if (!v) return;
  res.json({
    id: v.id,
    name: v.candidate.name,
    githubLogin: v.candidate.githubLogin,
    role: v.candidate.role,
    demoAccount: isDemoAccount(v.candidate.githubLogin),
    token: v.token,
    status: v.status,
    identity: v.identity ? { checked: v.identity.checked, proven: v.identity.proven, method: v.identity.method } : null,
    task: v.task && v.startedAt ? publicTask(v.task) : null,
    startedAt: v.startedAt ?? null,
    serverNow: new Date().toISOString(),
  });
});

app.post('/api/verifications/:id/ownership', async (req, res) => {
  const v = load(req, res);
  if (!v) return;
  if (v.status === 'completed') return res.status(409).json({ error: 'This verification is already complete.' });

  if (req.body?.skip) {
    store.update(v.id, { identity: { checked: true, proven: false, method: 'skipped', checkedAt: new Date().toISOString() }, status: 'identity_checked' });
    runTaskGen(v.id).catch(() => {});
    return res.json({ proven: false, method: 'skipped' });
  }
  try {
    const result = await checkOwnership(v.candidate.githubLogin, v.token);
    if (!result.proven) return res.json({ proven: false, message: 'The token was not found in your GitHub bio or in your 10 most recent public gists.' });
    store.update(v.id, { identity: { checked: true, ...result, checkedAt: new Date().toISOString() }, status: 'identity_checked' });
    runTaskGen(v.id).catch(() => {}); // warm up the task while the candidate reads the briefing
    res.json(result);
  } catch (err) {
    res.status(errorStatus(err)).json({ error: err.message });
  }
});

// Rapid recall: the server hands out one question at a time and times the answer itself,
// so a candidate can neither preview the questions nor reset the clock by reloading.
const recallOpen = (v) => v.recall && !v.recall.skipped && !v.recall.completedAt;

app.post('/api/verifications/:id/recall/next', async (req, res) => {
  let v = load(req, res);
  if (!v) return;
  if (!v.identity?.checked) return res.status(409).json({ error: 'Complete the account check first.' });
  if (v.status === 'completed' || v.startedAt) return res.json({ done: true });
  try {
    await runTaskGen(v.id);
  } catch (err) {
    return res.status(errorStatus(err)).json({ error: err.message });
  }
  v = store.get(v.id);
  if (!recallOpen(v)) return res.json({ done: true, skipped: Boolean(v.recall?.skipped) });

  const recall = structuredClone(v.recall);
  const index = recall.questions.findIndex((q) => !q.response);
  if (index === -1) {
    recall.completedAt = new Date().toISOString();
    store.update(v.id, { recall });
    return res.json({ done: true });
  }
  const q = recall.questions[index];
  q.servedAt ??= new Date().toISOString();
  store.update(v.id, { recall });
  const limitMs = recall.timeLimitSec * 1000;
  res.json({
    index,
    total: recall.questions.length,
    question: publicQuestion(q),
    timeLimitSec: recall.timeLimitSec,
    remainingMs: Math.max(0, new Date(q.servedAt).getTime() + limitMs - Date.now()),
  });
});

app.post('/api/verifications/:id/recall/answer', (req, res) => {
  const v = load(req, res);
  if (!v) return;
  if (!recallOpen(v)) return res.status(409).json({ error: 'There is no recall round in progress.' });
  const recall = structuredClone(v.recall);
  const q = recall.questions.find((x) => x.id === req.body?.qid);
  if (!q || !q.servedAt) return res.status(400).json({ error: 'Unknown question.' });
  if (q.response) return res.json({ ok: true }); // idempotent: a double click must not overwrite the first answer

  const ms = Date.now() - new Date(q.servedAt).getTime();
  const raw = Number(req.body?.choice);
  const choice = Number.isInteger(raw) && raw >= 0 && raw < q.options.length ? raw : -1; // -1 = "I don't remember"
  const timedOut = req.body?.timeout === true || ms > recall.timeLimitSec * 1000 + GRACE_MS;
  q.response = {
    choice: timedOut ? -1 : choice,
    correct: !timedOut && choice === q.answer,
    ms,
    timedOut,
    blurred: req.body?.blurred === true,
    answeredAt: new Date().toISOString(),
  };
  if (recall.questions.every((x) => x.response)) recall.completedAt = new Date().toISOString();
  store.update(v.id, { recall });
  res.json({ ok: true });
});

app.post('/api/verifications/:id/start', async (req, res) => {
  const v = load(req, res);
  if (!v) return;
  if (!v.identity?.checked) return res.status(409).json({ error: 'Complete the account check first.' });
  if (v.status === 'completed') return res.status(409).json({ error: 'This verification is already complete.' });
  try {
    const task = await runTaskGen(v.id);
    // Checked after generation, so calling /start directly cannot skip a recall round still being built.
    if (recallOpen(store.get(v.id))) return res.status(409).json({ error: 'Finish the rapid recall round first.' });
    const startedAt = v.startedAt ?? new Date().toISOString();
    store.update(v.id, { startedAt, status: 'in_progress' });
    res.json({ task: publicTask(task), startedAt, serverNow: new Date().toISOString() });
  } catch (err) {
    res.status(errorStatus(err)).json({ error: err.message });
  }
});

const num = (x, max = 1e9) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(max, Number(x))) : 0);
function cleanTelemetry(t = {}) {
  return {
    keystrokes: num(t.keystrokes),
    pasteCount: num(t.pasteCount),
    codePasteChars: num(t.codePasteChars),
    largestPaste: num(t.largestPaste),
    explanationPasteChars: num(t.explanationPasteChars),
    untypedInsertChars: num(t.untypedInsertChars),
    blurCount: num(t.blurCount),
    hiddenMs: num(t.hiddenMs),
    firstKeyMs: t.firstKeyMs == null ? null : num(t.firstKeyMs),
    ikiMean: num(t.ikiMean),
    ikiStd: num(t.ikiStd),
    ikiSamples: num(t.ikiSamples),
  };
}

app.post('/api/verifications/:id/submit', async (req, res) => {
  const v = load(req, res);
  if (!v) return;
  if (v.status !== 'in_progress' || !v.task) return res.status(409).json({ error: 'There is no task in progress.' });
  const code = String(req.body?.code ?? '').slice(0, 100000);
  const explanation = String(req.body?.explanation ?? '').slice(0, 5000);
  const submittedAt = new Date();
  const durationMs = submittedAt - new Date(v.startedAt);

  store.update(v.id, { status: 'grading' });
  try {
    const grading = await gradeSubmission(v.task, code, explanation);
    const done = store.update(v.id, {
      status: 'completed',
      completedAt: submittedAt.toISOString(),
      submission: { code, explanation, submittedAt: submittedAt.toISOString(), durationMs },
      telemetry: cleanTelemetry(req.body?.telemetry),
      grading,
    });
    const ats = await notifyAts(done, computeTrust(done), links(v.id));
    store.update(v.id, { ats });
    res.json({ ok: true });
  } catch (err) {
    store.update(v.id, { status: 'in_progress' });
    res.status(500).json({ error: err.message });
  }
});

// ---------- Pages ----------

app.get('/c/:id', (_req, res) => res.sendFile(path.join(here, 'public', 'candidate.html')));
app.get('/r/:id', (_req, res) => res.sendFile(path.join(here, 'public', 'report.html')));

app.listen(PORT, () => {
  console.log(`Provenance running at ${BASE_URL}${DEMO ? '  [DEMO MODE: @ada-demo and @quick-hire-dev are simulated]' : ''}`);
  console.log(`  AI model: OpenAI ${llmStatus().model}${llmStatus().state === 'disabled' ? ' (off: set OPENAI_API_KEY in .env)' : ''}`);
  console.log(`  GitHub token: ${process.env.GITHUB_TOKEN ? 'yes' : 'no (60 requests/hour limit)'}`);
});
