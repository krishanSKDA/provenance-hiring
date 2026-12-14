// Minimal GitHub client: REST API for metadata, github.com .patch files for commit timezones.
import { demoRoute } from './demo.js';

const API = 'https://api.github.com';
const TTL_MS = 10 * 60 * 1000;
const cache = new Map();

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function headers(accept = 'application/vnd.github+json') {
  const h = {
    Accept: accept,
    'User-Agent': 'provenance-verifier',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function request(url, { accept, json = true, fresh = false, auth = true } = {}) {
  const demo = demoRoute(url); // demo mode: fictional accounts are answered locally
  if (demo) {
    if (demo.status) throw new GitHubError(demo.status, `GitHub returned ${demo.status} for ${url}`);
    return demo.value;
  }

  const key = `${url}|${accept ?? ''}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.t < TTL_MS) return hit.v;

  const res = await fetch(url, {
    headers: auth ? headers(accept) : { 'User-Agent': 'provenance-verifier' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const limited = (res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0';
    throw new GitHubError(
      res.status,
      limited ? 'GitHub API rate limit reached. Add GITHUB_TOKEN to .env.' : `GitHub returned ${res.status} for ${url}`,
    );
  }
  const v = json ? await res.json() : await res.text();
  cache.set(key, { t: Date.now(), v });
  return v;
}

const enc = encodeURIComponent;
const api = (p, opts) => request(API + p, opts);

export const getUser = (login, opts) => api(`/users/${enc(login)}`, opts);
export const getRepos = (login) => api(`/users/${enc(login)}/repos?per_page=100&sort=pushed&type=owner`);
export const getTree = (owner, repo, ref) => api(`/repos/${enc(owner)}/${enc(repo)}/git/trees/${enc(ref)}?recursive=1`);

export async function getRepoCommits(owner, repo, { author, path, perPage = 100 } = {}) {
  const q = new URLSearchParams({ per_page: String(perPage) });
  if (author) q.set('author', author);
  if (path) q.set('path', path);
  try {
    return await api(`/repos/${enc(owner)}/${enc(repo)}/commits?${q}`);
  } catch (err) {
    if (err instanceof GitHubError && err.status === 409) return []; // empty repository
    throw err;
  }
}

export function getFileRaw(owner, repo, filePath, ref) {
  const p = filePath.split('/').map(enc).join('/');
  return api(`/repos/${enc(owner)}/${enc(repo)}/contents/${p}?ref=${enc(ref)}`, {
    accept: 'application/vnd.github.raw+json',
    json: false,
  });
}

// The commit's original "Date:" header keeps the author's UTC offset, which the REST API normalizes away.
export async function getCommitUtcOffset(owner, repo, sha) {
  try {
    const patch = await request(`https://github.com/${enc(owner)}/${enc(repo)}/commit/${sha}.patch`, {
      json: false,
      auth: false,
    });
    const m = patch.match(/^Date: .*([+-])(\d{2})(\d{2})\s*$/m);
    if (!m) return null;
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch {
    return null;
  }
}

// Proves the candidate controls the account: the one-time token must appear in their bio or a public gist.
export async function checkOwnership(login, token) {
  const user = await getUser(login, { fresh: true });
  if ((user.bio ?? '').includes(token)) return { proven: true, method: 'bio' };

  const gists = await api(`/users/${enc(login)}/gists?per_page=10`, { fresh: true });
  for (const gist of gists) {
    if ((gist.description ?? '').includes(token)) return { proven: true, method: 'gist', url: gist.html_url };
    for (const file of Object.values(gist.files ?? {})) {
      if (file.size > 5000) continue;
      const text = await request(file.raw_url, { json: false, fresh: true, auth: false }).catch(() => '');
      if (text.includes(token)) return { proven: true, method: 'gist', url: gist.html_url };
    }
  }
  return { proven: false };
}
