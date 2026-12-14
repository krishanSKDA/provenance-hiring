// Offline tests for the deterministic core (no GitHub or OpenAI calls).
process.env.DISABLE_LLM = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackTask } from '../src/taskgen.js';
import { gradeSubmission } from '../src/grader.js';
import { computeTrust } from '../src/trust.js';
import { buildIcs, badgeSvg } from '../src/integrations.js';

const FILE = `import { clamp } from './util.js';

export function paginate(items, page, size) {
  const pages = Math.ceil(items.length / size);
  if (page < 1 || page > pages) {
    return [];
  }
  const start = (page - 1) * size;
  return items.slice(start, start + size);
}

export function isAdult(user) {
  return user.age >= 18 && user.verified === true;
}
`.split('\n');

const meta = { repo: 'ada/shop', path: 'src/paginate.js', language: 'javascript' };

test('fallback task injects exactly one changed line', () => {
  const t = fallbackTask(FILE, meta, 'seed-1');
  assert.ok(t);
  const a = t.originalSnippet.split('\n');
  const b = t.buggySnippet.split('\n');
  assert.equal(a.length, b.length);
  assert.equal(a.filter((l, i) => l !== b[i]).length, 1);
  assert.notEqual(t.originalLine, t.buggyLine);
});

test('grader: restoring the original line counts as fixed', async () => {
  const t = fallbackTask(FILE, meta, 'seed-2');
  const g = await gradeSubmission(t, t.originalSnippet, 'paginate guards out-of-range pages so the API returns an empty list instead of throwing');
  assert.equal(g.fixCorrect, true);
  assert.equal(g.outcome, 'restored');
});

test('grader: unchanged submission is not fixed', async () => {
  const t = fallbackTask(FILE, meta, 'seed-3');
  const g = await gradeSubmission(t, t.buggySnippet, '');
  assert.equal(g.fixCorrect, false);
  assert.equal(g.outcome, 'unchanged');
  assert.equal(g.explanationScore, 0);
});

test('grader: whitespace-only differences still count as a fix', async () => {
  const t = fallbackTask(FILE, meta, 'seed-4');
  const g = await gradeSubmission(t, t.originalSnippet.replace(/ {2}/g, '\t'), 'x');
  assert.equal(g.fixCorrect, true);
});

function verification(overrides = {}) {
  return {
    id: 'abc',
    status: 'completed',
    candidate: { githubLogin: 'ada', name: 'Ada' },
    identity: { checked: true, proven: true, method: 'gist' },
    history: { signals: [{ impact: 5, severity: 'good', label: 'old account', detail: '' }] },
    task: { timeLimitSec: 600 },
    submission: { durationMs: 180000, code: '', explanation: '' },
    grading: { fixCorrect: true, outcome: 'restored', fixMethod: 'exact match', explanationScore: 4, explanationMethod: 'heuristic', redFlags: [] },
    telemetry: { keystrokes: 120, pasteCount: 0, codePasteChars: 0, largestPaste: 0, explanationPasteChars: 0, untypedInsertChars: 0, blurCount: 0, hiddenMs: 0, firstKeyMs: 4000, ikiMean: 180, ikiStd: 140, ikiSamples: 100 },
    ...overrides,
  };
}

test('trust: honest author is Verified', () => {
  const t = computeTrust(verification());
  assert.equal(t.complete, true);
  assert.equal(t.band, 'Verified');
  assert.ok(t.score >= 90);
});

test('trust: impostor pattern is High risk', () => {
  const t = computeTrust(
    verification({
      identity: { checked: true, proven: false, method: 'skipped' },
      grading: { fixCorrect: false, outcome: 'modified', fixMethod: 'Claude review', explanationScore: 1, explanationMethod: 'heuristic', redFlags: [] },
      telemetry: { keystrokes: 40, pasteCount: 2, codePasteChars: 600, largestPaste: 500, explanationPasteChars: 200, untypedInsertChars: 0, blurCount: 6, hiddenMs: 90000, firstKeyMs: 4000, ikiMean: 120, ikiStd: 10, ikiSamples: 60 },
    }),
  );
  assert.equal(t.band, 'High risk');
  assert.ok(t.score < 20);
  assert.ok(t.topReasons.every((r) => r.impact < 0));
});

test('trust: incomplete verification is provisional', () => {
  const t = computeTrust({ candidate: { githubLogin: 'ada' }, history: { signals: [] } });
  assert.equal(t.band, 'Provisional');
  assert.equal(t.complete, false);
});

test('ics invite is well-formed', () => {
  const ics = buildIcs({ id: 'x1', candidateName: 'Ada, L.', role: 'SWE', interviewAt: '2026-12-20T15:00:00.000Z', candidateUrl: 'http://a/c/x1', reportUrl: 'http://a/r/x1' });
  assert.match(ics, /BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20261220T150000Z/);
  assert.match(ics, /SUMMARY:Interview: Ada\\, L\. \(SWE\)/);
});

test('badge escapes and colors by band', () => {
  assert.match(badgeSvg({ band: 'High risk', score: 12, complete: true }), /#a8321f/);
  assert.match(badgeSvg({ band: 'High risk', score: 12, complete: true }), /High risk, 12/);
  assert.match(badgeSvg(null), /pending/);
});
