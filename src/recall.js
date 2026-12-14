// Rapid recall: timed multiple-choice questions about the candidate's own repositories.
// Finding an injected bug proves skill, not authorship: anyone good (or an AI) can do it.
// Recall proves memory. The author answers in seconds; an impostor must guess or search.
// Decoys are drawn from the candidate's OWN code (other folders, other files, other repos),
// so the right answer never stands out by style. Deterministic: no LLM needed.
import { getRepos, getTree, getFileRaw, getRepoCommits } from './github.js';
import { EXT_LANG, SKIP_DIR, SKIP_FILE, FUNCTION_HEADS, extOf, seedInt } from './taskgen.js';

export const RECALL_SEC = 20; // per question
export const GRACE_MS = 5000; // network latency allowance before an answer counts as late
export const FAST_MS = 8000; // "answered from memory"
export const SLOW_MS = 12000; // "long enough to look it up"
const MAX_QUESTIONS = 5;

// ---------- deterministic randomness ----------
export function rng(seed) {
  let a = seedInt(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (r, arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const uniq = (arr) => [...new Set(arr)];
const base = (p) => p.split('/').pop();
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mcq(r, { kind, prompt, answer, decoys, mono = true, source = null }) {
  const options = shuffle(r, [answer, ...shuffle(r, decoys).slice(0, 3)]);
  return { kind, prompt, options, answer: options.indexOf(answer), mono, source };
}

// ---------- 1. Dependencies ----------
const POOLS = {
  npm: ['react', 'lodash', 'axios', 'express', 'moment', 'chalk', 'commander', 'webpack', 'jest', 'typescript', 'vue', 'rxjs', 'uuid', 'dotenv', 'yargs', 'debug', 'eslint', 'prettier', 'mocha', 'ws', 'redux', 'next', 'socket.io', 'mongoose', 'cors', 'dayjs', 'zod', 'rollup', 'vite', 'ava', 'xo', 'tsd', 'got', 'execa', 'globby', 'vitest', 'chai', 'sinon', 'babel-loader', 'nodemon', 'tailwindcss', 'pg', 'redis', 'jsonwebtoken', 'bcrypt', 'react-router-dom'],
  pypi: ['requests', 'numpy', 'pandas', 'flask', 'django', 'pytest', 'click', 'pyyaml', 'sqlalchemy', 'scipy', 'matplotlib', 'fastapi', 'pydantic', 'boto3', 'celery', 'beautifulsoup4', 'pillow', 'tqdm', 'rich', 'httpx', 'black', 'mypy', 'uvicorn', 'jinja2', 'redis', 'psycopg2', 'scikit-learn', 'torch', 'aiohttp', 'typer'],
  go: ['github.com/spf13/cobra', 'github.com/gin-gonic/gin', 'github.com/stretchr/testify', 'github.com/sirupsen/logrus', 'go.uber.org/zap', 'github.com/gorilla/mux', 'github.com/pkg/errors', 'golang.org/x/sync', 'google.golang.org/grpc', 'github.com/spf13/viper', 'github.com/google/uuid', 'github.com/labstack/echo/v4', 'github.com/urfave/cli/v2', 'gopkg.in/yaml.v3'],
  cargo: ['serde', 'tokio', 'clap', 'anyhow', 'rand', 'regex', 'reqwest', 'log', 'thiserror', 'chrono', 'rayon', 'itertools', 'serde_json', 'tracing', 'once_cell', 'futures', 'env_logger', 'criterion'],
  ruby: ['rails', 'rspec', 'rake', 'sinatra', 'nokogiri', 'puma', 'sidekiq', 'devise', 'rubocop', 'pry', 'minitest', 'faraday', 'thor', 'rack'],
  maven: ['junit', 'guava', 'jackson-databind', 'slf4j-api', 'lombok', 'spring-boot-starter-web', 'commons-lang3', 'mockito-core', 'gson', 'log4j-core', 'junit-jupiter', 'assertj-core', 'spring-boot-starter-test', 'h2'],
  composer: ['laravel/framework', 'guzzlehttp/guzzle', 'symfony/console', 'monolog/monolog', 'phpunit/phpunit', 'symfony/http-foundation', 'vlucas/phpdotenv', 'nesbot/carbon', 'doctrine/orm'],
};
const MANIFESTS = {
  'package.json': 'npm', 'requirements.txt': 'pypi', 'pyproject.toml': 'pypi', 'go.mod': 'go',
  'Cargo.toml': 'cargo', Gemfile: 'ruby', 'pom.xml': 'maven', 'composer.json': 'composer',
};

export function parseManifest(name, text) {
  const all = (re) => [...text.matchAll(re)].map((m) => m[1]);
  try {
    switch (name) {
      case 'package.json': {
        const j = JSON.parse(text);
        return uniq(Object.keys({ ...j.dependencies, ...j.devDependencies, ...j.peerDependencies }));
      }
      case 'composer.json': {
        const j = JSON.parse(text);
        return uniq(Object.keys({ ...j.require, ...j['require-dev'] }));
      }
      case 'requirements.txt':
        return uniq(all(/^\s*([A-Za-z0-9][A-Za-z0-9_.-]*)/gm).map((s) => s.toLowerCase()));
      case 'pyproject.toml':
        return uniq([...all(/^\s*"([A-Za-z0-9][A-Za-z0-9_.-]*)\s*(?:[<>=~!;[\]"]|$)/gm), ...all(/^([A-Za-z0-9][A-Za-z0-9_-]*)\s*=\s*[\"{]/gm)].map((s) => s.toLowerCase()));
      case 'go.mod':
        return uniq(all(/^\s*(?:require\s+)?([a-z0-9.-]+\.[a-z]+\/\S+)\s+v\d/gm));
      case 'Cargo.toml': {
        const deps = [];
        let inDeps = false;
        for (const line of text.split('\n')) {
          const sec = line.match(/^\s*\[([^\]]+)\]/);
          if (sec) inDeps = /(^|\.)(dev-|build-)?dependencies$/.test(sec[1].trim());
          else if (inDeps) {
            const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*=/);
            if (m) deps.push(m[1]);
          }
        }
        return uniq(deps);
      }
      case 'Gemfile':
        return uniq(all(/^\s*gem\s+['"]([^'"]+)['"]/gm));
      case 'pom.xml':
        return uniq(all(/<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g));
      default:
        return [];
    }
  } catch {
    return [];
  }
}

export function dependencyQuestion(r, repoName, manifestName, text) {
  const pool = POOLS[MANIFESTS[manifestName]];
  if (!pool) return null;
  const deps = new Set(parseManifest(manifestName, text).map((d) => d.toLowerCase()));
  // The answer must come from the same popular pool as the decoys, or it would stand out as the odd one.
  // Packages named in the repository name are excluded: eslint is no secret for eslint-plugin-foo.
  const named = (p) => repoName.toLowerCase().includes(p.toLowerCase().split('/').pop());
  const real = pool.filter((p) => deps.has(p.toLowerCase()) && !named(p));
  const decoys = pool.filter((p) => !deps.has(p.toLowerCase()) && !named(p));
  if (!real.length || decoys.length < 3) return null;
  return mcq(r, {
    kind: 'dependency',
    prompt: `Which of these packages does \`${repoName}\` depend on (in \`${manifestName}\`)?`,
    answer: pick(r, real),
    decoys,
  });
}

// ---------- 2. Which file lives in this folder? ----------
const GENERIC_FILE = /^(index|main|__init__|__main__|mod|lib|app|utils?|helpers?|types|constants|config|setup|style|styles)\.[a-z0-9]+$/i;

export function fileQuestion(r, repoName, sourcePaths) {
  const byDir = {};
  for (const p of sourcePaths) (byDir[dirOf(p)] ??= []).push(base(p));
  const eligible = Object.keys(byDir).sort().flatMap((dir) => {
    const here = new Set(byDir[dir]);
    const reals = byDir[dir].filter((b) => !GENERIC_FILE.test(b));
    return reals.map((real) => {
      // Decoys are real file names from OTHER folders of the same repo, with the same extension.
      const decoys = uniq(sourcePaths.map(base)).filter((b) => !here.has(b) && !GENERIC_FILE.test(b) && extOf(b) === extOf(real));
      return decoys.length >= 3 ? { dir, real, decoys } : null;
    }).filter(Boolean);
  });
  if (!eligible.length) return null;
  const { dir, real, decoys } = pick(r, eligible);
  return mcq(r, {
    kind: 'file',
    prompt: dir ? `In \`${repoName}\`, which of these files is in the folder \`${dir}/\`?` : `In \`${repoName}\`, which of these files is in the top-level folder?`,
    answer: real,
    decoys,
  });
}

// ---------- 3. Which function is defined in this file? ----------
const NOT_A_NAME = new Set(['constructor', 'render', 'main', 'init', 'toString', 'setUp', 'tearDown', 'get', 'set', 'then', 'catch', 'function', 'return', 'async', 'await', 'super', 'test', 'it', 'describe', 'new', 'default']);

export function extractFunctionNames(text) {
  const names = [];
  for (const line of text.split('\n')) {
    for (const re of FUNCTION_HEADS) {
      const m = line.match(re);
      if (m) {
        if (m[1].length >= 4 && !NOT_A_NAME.has(m[1])) names.push(m[1]);
        break;
      }
    }
  }
  return uniq(names);
}

// Answer and decoys must share a naming style, or a PascalCase answer among camelCase decoys gives itself away.
const nameStyle = (n) => (/^[A-Z]/.test(n) ? 'pascal' : n.includes('_') ? 'snake' : 'camel');

export function functionQuestion(r, filePath, content, otherContents, avoidName) {
  let names = extractFunctionNames(content);
  if (names.length > 1 && avoidName) names = names.filter((n) => n !== avoidName);
  // Decoys are functions from the candidate's OTHER files that do not appear anywhere in this file.
  const pool = uniq(otherContents.flatMap(extractFunctionNames)).filter((n) => !new RegExp(`\\b${escRe(n)}\\b`).test(content));
  for (const answer of shuffle(r, names)) {
    const decoys = pool.filter((n) => nameStyle(n) === nameStyle(answer));
    if (decoys.length >= 3) return mcq(r, { kind: 'function', prompt: `Which of these functions is defined in \`${filePath}\`?`, answer, decoys });
  }
  return null;
}

// ---------- 4. Which of your repositories contains this path? ----------
export function repoQuestion(r, repoName, sourcePaths, otherRepoNames) {
  const lower = (s) => s.toLowerCase();
  const names = [repoName, ...otherRepoNames];
  const paths = sourcePaths.filter(
    (p) => p.includes('/') && p.length <= 70 && !GENERIC_FILE.test(base(p)) && !names.some((n) => lower(p).includes(lower(n))),
  );
  const others = uniq(otherRepoNames).filter((n) => n !== repoName);
  if (!paths.length || others.length < 3) return null;
  return mcq(r, {
    kind: 'repo',
    prompt: `Which of your repositories contains the file \`${pick(r, paths)}\`?`,
    answer: repoName,
    decoys: others.slice(0, 5),
  });
}

// ---------- 5. Which commit belongs to this repository? ----------
const NOISE_COMMIT = /^(merge|bump|release|revert|initial commit|first commit|wip|update readme|readme|v?\d+\.\d+|meta tweaks|minor|cleanup|typo)/i;

export function cleanCommitMessages(messages, repoNames) {
  return uniq(
    messages
      .map((m) => String(m ?? '').split('\n')[0].replace(/\s*\((?:#|GH-)\d+\)\s*$/i, '').trim()) // PR numbers are a clue
      .filter((m) => m.length >= 12 && m.length <= 90 && /\s/.test(m) && !NOISE_COMMIT.test(m) && !/\d+\.\d+\.\d+/.test(m))
      .filter((m) => !repoNames.some((n) => m.toLowerCase().includes(n.toLowerCase()))),
  );
}

export function commitQuestion(r, repoName, ownMessages, otherMessages, repoNames) {
  const own = cleanCommitMessages(ownMessages, repoNames);
  const ownSet = new Set(own);
  const decoys = cleanCommitMessages(otherMessages, repoNames).filter((m) => !ownSet.has(m));
  if (!own.length || decoys.length < 3) return null;
  return mcq(r, { kind: 'commit', prompt: `Which of these commit messages did you write in \`${repoName}\`?`, answer: pick(r, own), decoys, mono: false });
}

// ---------- Assembly ----------
export async function generateRecall(v, task) {
  const r = rng(`${v.id}:recall`);
  const repos = (await getRepos(v.candidate.githubLogin)).filter((x) => !x.fork && x.size > 0);
  const repo = repos.find((x) => x.full_name === task.repo);
  if (!repo) return { skipped: true, reason: 'The task repository is not among the candidate’s original repositories.', questions: [] };
  const owner = repo.owner.login;
  const login = owner; // canonical casing, so cached commit lists from the history analysis are reused
  const ref = repo.default_branch;
  const others = repos.filter((x) => x.id !== repo.id);

  const tree = await getTree(owner, repo.name, ref);
  const blobs = tree.tree.filter((t) => t.type === 'blob');
  const sources = blobs.filter((t) => EXT_LANG[extOf(t.path)] && !SKIP_DIR.test(t.path) && !/(^|\/)\./.test(t.path));
  const sourcePaths = sources.map((t) => t.path);
  const questions = [];
  const add = (q) => q && questions.push(q);

  const manifest = blobs.find((t) => MANIFESTS[t.path]);
  if (manifest) {
    const text = await getFileRaw(owner, repo.name, manifest.path, ref).catch(() => null);
    if (text) add(dependencyQuestion(r, repo.name, manifest.path, text));
  }

  add(fileQuestion(r, repo.name, sourcePaths));

  const content = await getFileRaw(owner, repo.name, task.path, ref).catch(() => '');
  const siblings = shuffle(
    r,
    sources.filter((t) => t.path !== task.path && extOf(t.path) === extOf(task.path) && t.size >= 600 && t.size <= 40000 && !SKIP_FILE.test(base(t.path))),
  ).slice(0, 2);
  const siblingTexts = await Promise.all(siblings.map((t) => getFileRaw(owner, repo.name, t.path, ref).catch(() => '')));
  add(functionQuestion(r, task.path, content, siblingTexts, task.functionName));

  add(repoQuestion(r, repo.name, sourcePaths, others.slice(0, 6).map((x) => x.name)));

  const commitRepos = [repo, ...others.slice(0, 3)];
  const messages = await Promise.all(
    commitRepos.map((x) =>
      getRepoCommits(x.owner.login, x.name, { author: login })
        .then((cs) => cs.filter((c) => c.author?.login?.toLowerCase() === login.toLowerCase()).map((c) => c.commit.message))
        .catch(() => []),
    ),
  );
  add(commitQuestion(r, repo.name, messages[0], messages.slice(1).flat(), commitRepos.map((x) => x.name)));

  if (questions.length < 3) {
    return { skipped: true, reason: `Only ${questions.length} recall question(s) could be built from ${repo.full_name}.`, questions: [] };
  }
  return {
    generatedAt: new Date().toISOString(),
    repo: repo.full_name,
    timeLimitSec: RECALL_SEC,
    questions: questions.slice(0, MAX_QUESTIONS).map((q, i) => ({ id: `q${i + 1}`, ...q })),
  };
}

// What the candidate sees: never the answer.
export const publicQuestion = (q) => ({ id: q.id, kind: q.kind, prompt: q.prompt, options: q.options, mono: q.mono });

export function recallSummary(recall) {
  const qs = recall?.questions ?? [];
  const answered = qs.filter((q) => q.response);
  const correct = answered.filter((q) => q.response.correct);
  const times = correct.map((q) => q.response.ms).sort((a, b) => a - b);
  return {
    total: qs.length,
    answered: answered.length,
    correct: correct.length,
    wrong: answered.filter((q) => !q.response.correct && q.response.choice >= 0 && !q.response.timedOut).length,
    dontKnow: answered.filter((q) => q.response.choice < 0 && !q.response.timedOut).length,
    timedOut: answered.filter((q) => q.response.timedOut).length,
    slowCorrect: correct.filter((q) => q.response.ms > SLOW_MS).length,
    blurred: answered.filter((q) => q.response.blurred).length,
    medianCorrectMs: times.length ? times[Math.floor((times.length - 1) / 2)] : null,
  };
}
