// Offline tests for the rapid recall round (no GitHub or OpenAI calls).
process.env.DISABLE_LLM = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rng, parseManifest, dependencyQuestion, fileQuestion, functionQuestion, repoQuestion,
  commitQuestion, extractFunctionNames, recallSummary,
} from '../src/recall.js';
import { computeTrust } from '../src/trust.js';

const valid = (q) => {
  assert.ok(q, 'question was built');
  assert.equal(q.options.length, 4);
  assert.equal(new Set(q.options).size, 4, 'options are distinct');
  assert.ok(q.answer >= 0 && q.answer < 4);
};

test('manifests: package.json, requirements.txt, go.mod, Cargo.toml', () => {
  assert.deepEqual(parseManifest('package.json', '{"dependencies":{"express":"^5"},"devDependencies":{"jest":"1"}}'), ['express', 'jest']);
  assert.deepEqual(parseManifest('requirements.txt', '# deps\nFlask>=2.0\nrequests==2.31\n-e .\n'), ['flask', 'requests']);
  assert.deepEqual(parseManifest('go.mod', 'module x\n\nrequire (\n\tgithub.com/spf13/cobra v1.8.0\n)\n'), ['github.com/spf13/cobra']);
  assert.deepEqual(parseManifest('Cargo.toml', '[package]\nname = "x"\n[dependencies]\nserde = "1"\ntokio = { version = "1" }\n[profile.release]\nlto = true\n'), ['serde', 'tokio']);
  assert.deepEqual(parseManifest('package.json', 'not json'), []);
});

test('dependency question: answer is a real dependency, decoys are not', () => {
  const q = dependencyQuestion(rng('a'), 'shop', 'package.json', '{"dependencies":{"express":"^5","left-pad":"1"}}');
  valid(q);
  assert.equal(q.options[q.answer], 'express'); // left-pad is not in the pool, so it would stand out
  assert.ok(!q.options.filter((_, i) => i !== q.answer).includes('left-pad'));
  assert.equal(dependencyQuestion(rng('a'), 'shop', 'package.json', '{"dependencies":{"left-pad":"1"}}'), null);
});

test('file question: decoys come from other folders of the same repo', () => {
  const paths = ['src/rules/no-loop.js', 'src/rules/prefer-at.js', 'src/utils/escape.js', 'src/utils/walk.js', 'lib/cli.js', 'lib/report.js', 'src/index.js'];
  const q = fileQuestion(rng('b'), 'shop', paths);
  valid(q);
  const dir = q.prompt.match(/`([^`]+)\/`\?$/)?.[1] ?? '';
  const inDir = new Set(paths.filter((p) => p.split('/').slice(0, -1).join('/') === dir).map((p) => p.split('/').pop()));
  assert.ok(inDir.has(q.options[q.answer]));
  for (const [i, o] of q.options.entries()) if (i !== q.answer) assert.ok(!inDir.has(o), `${o} must not be in ${dir}`);
  assert.ok(!q.options.includes('index.js'), 'generic names are never used');
});

test('function question: answer is defined in the file, decoys appear nowhere in it', () => {
  const file = 'export function paginate(a) {\n  return a;\n}\nexport const clampPage = (p) => p;\n';
  const others = ['function parseQuery(q) {}\nfunction buildIndex() {}\n', 'export async function fetchUsers() {}\nconst slugify = (s) => s;\n'];
  const q = functionQuestion(rng('c'), 'src/page.js', file, others, 'paginate');
  valid(q);
  assert.equal(q.options[q.answer], 'clampPage'); // the task's own function is avoided when another exists
  for (const [i, o] of q.options.entries()) if (i !== q.answer) assert.ok(!file.includes(o));
  assert.deepEqual(extractFunctionNames('def load_config(path):\n    pass\nfunc (s *Srv) HandleLogin(w http.ResponseWriter) {\n'), ['load_config', 'HandleLogin']);
});

test('repo question: never uses a path that names a repository', () => {
  const q = repoQuestion(rng('d'), 'shop', ['shop/cart.js', 'src/cart/total.js'], ['blog', 'dotfiles', 'cli-tools']);
  valid(q);
  assert.equal(q.options[q.answer], 'shop');
  assert.match(q.prompt, /src\/cart\/total\.js/);
  assert.equal(repoQuestion(rng('d'), 'shop', ['src/a/b.js'], ['blog']), null, 'needs 3 other repositories');
});

test('commit question: filters noise and messages that name a repo', () => {
  const own = ['Merge pull request #4 from x/y', 'Add retry with backoff to the payment client', 'v1.2.0', 'typo'];
  const other = ['Render drafts with a watermark in preview', 'Support nested tags in the sidebar', 'Cache avatar lookups for an hour', 'Fix the shop checkout total rounding'];
  const q = commitQuestion(rng('e'), 'shop', own, other, ['shop', 'blog']);
  valid(q);
  assert.equal(q.options[q.answer], 'Add retry with backoff to the payment client');
  assert.ok(!q.options.some((o) => o.includes('shop')));
  assert.equal(q.mono, false);
});

test('no giveaways: repo-named packages, mixed naming styles, PR numbers, test folders', async () => {
  const pkg = '{"dependencies":{"eslint":"9","chalk":"5"}}';
  for (const seed of ['1', '2', '3', '4']) {
    const dq = dependencyQuestion(rng(seed), 'eslint-plugin-foo', 'package.json', pkg);
    assert.equal(dq.options[dq.answer], 'chalk');
    assert.ok(!dq.options.includes('eslint'));
  }
  const fq = functionQuestion(rng('s'), 'a.js', 'const visitor = { MemberExpression(node) {\n}};\nfunction checkNode(n) {\n}\n',
    ['function renameRule() {}\nfunction getRules() {}\nfunction loadAll() {}\n'], null);
  assert.equal(fq.options[fq.answer], 'checkNode', 'only camelCase decoys exist, so the PascalCase name is not used');
  const cq = commitQuestion(rng('p'), 'shop', ['Add retry with backoff to the client (#2477)'], ['Render drafts with a watermark', 'Support nested tags in sidebar', 'Cache avatar lookups for an hour (GH-12)'], ['shop']);
  assert.ok(cq.options.every((o) => !/#\d|GH-/.test(o)));
  const { SKIP_DIR } = await import('../src/taskgen.js');
  assert.ok(SKIP_DIR.test('test/unit/boolean.js') && SKIP_DIR.test('src/__tests__/a.js') && !SKIP_DIR.test('src/latest/a.js'));
});

test('questions are deterministic per seed', () => {
  const paths = ['a/x.js', 'a/y.js', 'b/z.js', 'b/w.js', 'c/v.js', 'c/u.js'];
  assert.deepEqual(fileQuestion(rng('same'), 'r', paths), fileQuestion(rng('same'), 'r', paths));
});

// ---------- trust scoring ----------
const q = (correct, ms, extra = {}) => ({ options: ['a', 'b', 'c', 'd'], answer: 0, response: { choice: correct ? 0 : 1, correct, ms, timedOut: false, blurred: false, ...extra } });
const base = {
  id: 'x', status: 'completed', candidate: { githubLogin: 'ada', name: 'Ada' },
  identity: { checked: true, proven: true, method: 'gist' }, history: { signals: [] },
};
const reasons = (recall) => computeTrust({ ...base, recall }).sections.find((s) => s.id === 'recall').reasons;

test('trust: fast, correct recall earns the full bonus', () => {
  const r = reasons({ completedAt: 'now', questions: [q(true, 3000), q(true, 4000), q(true, 5000), q(true, 2500), q(false, 6000, { choice: -1 })] });
  assert.equal(r[0].impact, 15);
  assert.equal(r.length, 1);
});

test('trust: wrong guesses and slow lookups are penalized', () => {
  const r = reasons({ completedAt: 'now', questions: [q(false, 9000), q(false, 7000), q(true, 15000, { blurred: true }), q(true, 18000), q(false, 25000, { choice: -1, timedOut: true })] });
  const impacts = r.map((x) => x.impact);
  assert.ok(impacts.includes(-12), 'wrong answers');
  assert.ok(impacts.includes(-6), 'slow correct answers');
  assert.ok(impacts.includes(-8), 'left the window');
  assert.ok(impacts.every((i) => i < 0));
});

test('trust: a high score without proven account control is capped at Needs review', () => {
  const v = {
    ...base, identity: { checked: true, proven: false, method: 'skipped' },
    history: { signals: [{ impact: 30, severity: 'good', label: 'x', detail: '' }] },
    recall: { completedAt: 'now', questions: [q(true, 2000), q(true, 2000), q(true, 2000)] },
    grading: { fixCorrect: true, outcome: 'restored', fixMethod: 'exact match', explanationScore: 5, explanationMethod: 'heuristic', redFlags: [] },
    task: { timeLimitSec: 600 }, submission: { durationMs: 60000 }, telemetry: { blurCount: 0, hiddenMs: 0 },
  };
  const t = computeTrust(v);
  assert.ok(t.score >= 75);
  assert.equal(t.band, 'Needs review');
  assert.match(t.cap, /did not prove control/);
  assert.equal(computeTrust({ ...v, identity: { checked: true, proven: true, method: 'gist' } }).band, 'Verified');
});

test('trust: recall in progress keeps the score provisional; skipped recall does not', () => {
  const graded = { ...base, grading: { fixCorrect: true, outcome: 'restored', fixMethod: 'exact match', explanationScore: 4, explanationMethod: 'heuristic', redFlags: [] }, task: { timeLimitSec: 600 }, submission: { durationMs: 1000 }, telemetry: { blurCount: 0, hiddenMs: 0 } };
  assert.equal(computeTrust({ ...graded, recall: { questions: [q(true, 1000)] } }).complete, false);
  assert.equal(computeTrust({ ...graded, recall: { skipped: true, reason: 'tiny repo', questions: [] } }).complete, true);
  assert.equal(recallSummary({ questions: [q(true, 1000), q(true, 3000)] }).medianCorrectMs, 1000);
});
