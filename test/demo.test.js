// Demo mode must work fully offline: every GitHub call for the demo accounts is answered locally.
process.env.DEMO_MODE = '1';
process.env.DISABLE_LLM = '1';
globalThis.fetch = async (url) => {
  throw new Error(`network call in demo test: ${url}`);
};

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { analyzeHistory } = await import('../src/signals.js');
const { generateTask } = await import('../src/taskgen.js');
const { generateRecall } = await import('../src/recall.js');
const { checkOwnership } = await import('../src/github.js');
const { demoPublishGist, isDemoAccount } = await import('../src/demo.js');

const labels = (h) => h.signals.map((s) => s.label).join(' | ');

test('honest demo account: clean history with a matching timezone', async () => {
  const h = await analyzeHistory('ada-demo', 'Europe/Berlin');
  assert.ok(h.signals.every((s) => s.impact >= 0), labels(h));
  assert.match(labels(h), /match the claimed location/);
});

test('fraud demo account: every history red flag fires', async () => {
  const h = await analyzeHistory('quick-hire-dev', 'America/New_York');
  const l = labels(h);
  for (const re of [/only 40 days old/, /repositories created on/, /committed at the same moment/, /predate their repository/, /UTC\+09:00/]) assert.match(l, re);
});

test('demo accounts produce a task and a full recall round', async () => {
  for (const login of ['ada-demo', 'quick-hire-dev']) {
    const v = { id: `t-${login}`, candidate: { githubLogin: login } };
    const task = await generateTask(v);
    assert.ok(task.fileAuthoredByCandidate, `${login}: task file was committed by the candidate`);
    assert.ok(!task.path.startsWith('test/'));
    const recall = await generateRecall(v, task);
    assert.ok(!recall.skipped, recall.reason);
    assert.equal(recall.questions.length, 5);
  }
});

test('ownership is proven only after the simulated gist is published', async () => {
  assert.equal((await checkOwnership('ada-demo', 'provenance-abc123')).proven, false);
  demoPublishGist('ada-demo', 'provenance-abc123');
  assert.equal((await checkOwnership('ada-demo', 'provenance-abc123')).proven, true);
  assert.equal(isDemoAccount('torvalds'), false, 'real accounts are never simulated');
});
