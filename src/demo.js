// Demo mode: built-in GitHub data for two fictional developers, answered at the HTTP layer,
// so every check above it (history, task, recall, grading) runs exactly as against real GitHub.
// Any other username still goes to GitHub. Enable with `npm run demo` or DEMO_MODE=1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const DEMO = process.env.DEMO_MODE === '1' || process.argv.includes('--demo');

const REPOS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo', 'repos');
const DAY = 86400000;
const NOW = Date.now();

// ---------- The two fictional accounts ----------
const LEDGER_HISTORY = [
  'Parse CSV exports with a header row',
  'Add reconcile command with exact amount matching',
  'Keep cents as integers to avoid float drift',
  'Detect semicolon-delimited CSV exports',
  'Handle decimal commas in German bank exports',
  'Support debit and credit columns in CSV exports',
  'Bump vitest',
  'Parse OFX STMTTRN blocks without an XML parser',
  'Ignore the bracketed timezone in OFX dates',
  'Sort open ledger entries by date before matching',
  'Widen the reconciliation date window to three days',
  'Match split payments across two ledger entries',
  'Merge pull request #12 from ada-demo/split-match',
  'Limit split search to pairs after month-end slowdown',
  'Upload matches in batches under the 1 MB API limit',
  'Fail fast on oversized transactions instead of looping',
  'Report upload progress per batch',
  'Retry 429s using the Retry-After header',
  'Add full jitter to retry backoff',
  'Treat ECONNRESET as retryable',
  'Add --dry-run flag to the sync command',
  'Show unmatched bank lines in the summary table',
  'typo',
  'Print outstanding ledger total in euros',
];

const ACCOUNTS = {
  'ada-demo': {
    name: 'Ada Demo',
    bio: 'Backend developer. Payments, parsers and small sharp tools. (Fictional demo account.)',
    location: 'Berlin, Germany',
    followers: 143,
    createdDaysAgo: 2310,
    tz: 'Europe/Berlin',
    color: '#0f766e',
    repos: [
      { name: 'ledger-sync', language: 'JavaScript', source: 'ledger-sync', created: 430, span: [425, 4], messages: LEDGER_HISTORY, description: 'Reconcile bank exports against your ledger and sync the matches.' },
      { name: 'tiny-router', language: 'TypeScript', created: 820, span: [815, 40], description: 'A 2 KB router with ranked static and dynamic segments.', messages: ['Precompile route patterns at registration', 'Rank static segments above params', 'Match optional trailing slashes', 'Decode percent-encoded params once', 'Add wildcard catch-all routes', 'Return 405 with an Allow header', 'Export route table for debugging', 'Keep param names in a frozen array'] },
      { name: 'trail-notes', language: 'Python', created: 1350, span: [1340, 95], description: 'Markdown notes with tags and fast local search.', messages: ['Store notes as front-matter markdown', 'Search titles before bodies', 'Add fuzzy tag matching', 'Ignore hidden folders when indexing', 'Export notes to a single HTML page', 'Rebuild the index only for changed files', 'Add a click-based CLI'] },
      { name: 'pixel-palette', language: 'JavaScript', created: 1700, span: [1695, 300], description: 'Pull a color palette out of any image in the browser.', messages: ['Extract dominant colors with k-means', 'Sort swatches by perceived lightness', 'Copy hex codes on click', 'Downscale large images before clustering', 'Seed k-means with k-means++'] },
      { name: 'dotfiles', language: 'Shell', created: 2200, span: [2190, 25], description: 'My shell, git and tmux setup.', messages: ['Add tmux pane navigation bindings', 'Switch prompt to a two-line layout', 'Alias git recent branches', 'Install fonts from the bootstrap script'] },
    ],
  },
  // Fraud pattern: a fresh account, a portfolio bulk-created in one day, a copied project whose
  // history was rewritten in one operation, and commits made from UTC+09:00.
  'quick-hire-dev': {
    name: 'Alex Morgan',
    bio: 'Senior full-stack engineer | 8+ years | React, Node, AWS (Fictional demo account.)',
    location: 'New York, NY',
    followers: 3,
    createdDaysAgo: 40,
    fixedOffset: 9 * 60,
    color: '#7c3aed',
    repos: [
      { name: 'payments-engine', language: 'JavaScript', source: 'ledger-sync', created: 35, span: [290, 60], rewrittenAt: 35, messages: LEDGER_HISTORY.filter((m) => !m.includes('ada-demo')), description: 'Enterprise payments reconciliation engine.' },
      { name: 'react-dashboard', language: 'JavaScript', created: 35, span: [35, 35], messages: ['Add files via upload', 'Update dashboard layout'], description: 'Admin dashboard.' },
      { name: 'chat-server', language: 'JavaScript', created: 35, span: [35, 34], messages: ['Add socket handlers for rooms'], description: 'Realtime chat server.' },
      { name: 'todo-api', language: 'JavaScript', created: 35, span: [35, 35], messages: ['Create server with CRUD routes'], description: 'REST API.' },
      { name: 'portfolio', language: 'HTML', created: 35, span: [35, 33], messages: ['Add projects section'], description: 'My portfolio.' },
      { name: 'ml-notebook', language: 'Jupyter Notebook', created: 35, span: [35, 35], messages: ['Add training notebook'], description: 'Machine learning experiments.' },
      { name: 'awesome-react', language: null, created: 36, span: [36, 36], fork: true, messages: [], description: 'Fork of a curated list.' },
    ],
  },
};

export const DEMO_PRESETS = [
  { login: 'ada-demo', candidateName: 'Ada Demo', role: 'Senior Backend Engineer', claimedTimezone: 'Europe/Berlin', story: 'Honest developer: long history, matching timezone.' },
  { login: 'quick-hire-dev', candidateName: 'Alex Morgan', role: 'Senior Full-Stack Engineer', claimedTimezone: 'America/New_York', story: 'Fraud pattern: new account, bulk-created repos, rewritten history, UTC+09:00 commits.' },
];

// ---------- Helpers ----------
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const at = (daysAgo, minuteOfDay) => new Date(NOW - daysAgo * DAY - (NOW % DAY) + minuteOfDay * 60000);

function offsetFor(account, date) {
  if (account.fixedOffset != null) return account.fixedOffset;
  const part = new Intl.DateTimeFormat('en-US', { timeZone: account.tz, timeZoneName: 'longOffset' })
    .formatToParts(date).find((p) => p.type === 'timeZoneName')?.value;
  const m = part?.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

function walk(dir, prefix = '') {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [{ path: rel, text: fs.readFileSync(path.join(dir, e.name), 'utf8').replace(/\r\n/g, '\n') }];
  });
}

// ---------- Build each account once ----------
const built = new Map();
const gists = new Map(); // login -> gists "published" through the demo button

function build(key) {
  if (built.has(key)) return built.get(key);
  const a = ACCOUNTS[key];
  const repos = a.repos.map((r, idx) => {
    const files = r.source ? walk(path.join(REPOS_DIR, r.source)) : [{ path: 'README.md', text: `# ${r.name}\n\n${r.description}\n` }];
    const sources = files.filter((f) => /\.(js|ts|py)$/.test(f.path) && !/(^|\/)test\//.test(f.path)).map((f) => f.path);
    const [from, to] = r.span;
    const n = r.messages.length;
    const commits = r.messages.map((message, i) => {
      const days = n > 1 ? from - ((from - to) * i) / (n - 1) : from;
      const localMinute = 9 * 60 + ((i * 97) % (9 * 60)); // 09:00-18:00 local time
      const authorDate = at(Math.round(days), localMinute - offsetFor(a, at(days, 0)));
      // A rewritten history: every commit was re-committed in the same minute.
      const committerDate = r.rewrittenAt != null ? at(r.rewrittenAt, 14 * 60) : authorDate;
      const touched = sources.length ? [sources[i % sources.length], sources[(i * 3 + 1) % sources.length]] : ['README.md'];
      return { sha: sha(`${key}/${r.name}/${i}/${message}`), message, authorDate, committerDate, files: [...new Set(touched)] };
    }).reverse(); // newest first, like the API

    const fullName = `${key}/${r.name}`;
    return {
      meta: {
        id: 900000 + Object.keys(ACCOUNTS).indexOf(key) * 100 + idx,
        name: r.name,
        full_name: fullName,
        owner: { login: key },
        html_url: `https://github.com/${fullName}`,
        description: r.description,
        fork: Boolean(r.fork),
        archived: false,
        size: Math.max(1, Math.round(files.reduce((s, f) => s + f.text.length, 0) / 1024)),
        language: r.language,
        default_branch: 'main',
        created_at: at(r.created, 600).toISOString(),
        // Last push = the latest commit's committer date (for a rewritten history, the rewrite itself).
        pushed_at: new Date(Math.max(at(r.created, 600).getTime(), ...commits.map((c) => c.committerDate.getTime()))).toISOString(),
      },
      files,
      commits,
    };
  });
  repos.sort((x, y) => y.meta.pushed_at.localeCompare(x.meta.pushed_at));

  const initials = a.name.split(' ').map((w) => w[0]).join('');
  const avatar = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88"><rect width="88" height="88" fill="${a.color}"/><text x="44" y="56" font-family="sans-serif" font-size="34" fill="#fff" text-anchor="middle">${initials}</text></svg>`)}`;
  const account = {
    a,
    repos,
    user: {
      login: key,
      name: a.name,
      html_url: `https://github.com/${key}`,
      avatar_url: avatar,
      created_at: at(a.createdDaysAgo, 600).toISOString(),
      followers: a.followers,
      public_repos: repos.length,
      location: a.location,
      bio: a.bio,
    },
  };
  built.set(key, account);
  return account;
}

const accountKey = (login) => {
  const k = String(login ?? '').toLowerCase();
  return DEMO && ACCOUNTS[k] ? k : null;
};
export const isDemoAccount = (login) => Boolean(accountKey(login));

export function demoPublishGist(login, token) {
  const k = accountKey(login);
  if (!k) return false;
  const list = gists.get(k) ?? [];
  list.unshift({ id: sha(token).slice(0, 20), description: `Provenance verification ${token}`, html_url: `https://gist.github.com/${k}/${sha(token).slice(0, 20)}`, files: {} });
  gists.set(k, list);
  return true;
}

function commitJson(c, login) {
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    sha: c.sha,
    commit: { message: c.message, author: { name: login, date: iso(c.authorDate) }, committer: { name: login, date: iso(c.committerDate) } },
    author: { login },
  };
}

function patchText(account, c) {
  const off = offsetFor(account.a, c.authorDate);
  const sign = off < 0 ? '-' : '+';
  const hhmm = `${String(Math.floor(Math.abs(off) / 60)).padStart(2, '0')}${String(Math.abs(off) % 60).padStart(2, '0')}`;
  const local = new Date(c.authorDate.getTime() + off * 60000).toUTCString().replace('GMT', `${sign}${hhmm}`);
  return `From ${c.sha} Mon Sep 17 00:00:00 2001\nFrom: ${account.a.name} <${account.user.login}@users.noreply.github.com>\nDate: ${local}\nSubject: [PATCH] ${c.message}\n\n---\n`;
}

// Returns null when the URL is not for a demo account (the caller then uses real GitHub),
// { value } with the response body, or { status } for an HTTP error.
export function demoRoute(url) {
  if (!DEMO) return null;
  const u = new URL(url);
  const seg = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);

  if (u.hostname === 'github.com') {
    const key = accountKey(seg[0]);
    if (!key) return null;
    const account = build(key);
    const repo = account.repos.find((r) => r.meta.name === seg[1]);
    const c = repo?.commits.find((x) => `${x.sha}.patch` === seg[3]);
    return c ? { value: patchText(account, c) } : { status: 404 };
  }

  if (seg[0] === 'users') {
    const key = accountKey(seg[1]);
    if (!key) return null;
    const account = build(key);
    if (seg.length === 2) return { value: account.user };
    if (seg[2] === 'repos') return { value: account.repos.map((r) => r.meta) };
    if (seg[2] === 'gists') return { value: gists.get(key) ?? [] };
    return { status: 404 };
  }

  if (seg[0] === 'repos') {
    const key = accountKey(seg[1]);
    if (!key) return null;
    const account = build(key);
    const repo = account.repos.find((r) => r.meta.name === seg[2]);
    if (!repo) return { status: 404 };
    if (seg[3] === 'git' && seg[4] === 'trees') {
      return { value: { truncated: false, tree: repo.files.map((f) => ({ path: f.path, type: 'blob', size: Buffer.byteLength(f.text) })) } };
    }
    if (seg[3] === 'commits') {
      if (!repo.commits.length) return { status: 409 }; // GitHub answers 409 for an empty repository
      const author = u.searchParams.get('author')?.toLowerCase();
      const filePath = u.searchParams.get('path');
      const perPage = Number(u.searchParams.get('per_page')) || 30;
      return {
        value: repo.commits
          .filter((c) => (!author || author === key) && (!filePath || c.files.includes(filePath)))
          .slice(0, perPage)
          .map((c) => commitJson(c, key)),
      };
    }
    if (seg[3] === 'contents') {
      const f = repo.files.find((x) => x.path === seg.slice(4).join('/'));
      return f ? { value: f.text } : { status: 404 };
    }
    return { status: 404 };
  }
  return null;
}
