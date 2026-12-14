// History integrity: cheap, explainable signals from a candidate's public GitHub history.
import { getUser, getRepos, getRepoCommits, getCommitUtcOffset } from './github.js';

const DAY = 86400000;

export function signal(impact, severity, label, detail) {
  return { impact, severity, label, detail };
}

export function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function tzOffsetMinutes(tz, date) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(date)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = part?.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

export function fmtOffset(min) {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return `UTC${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function analyzeHistory(login, claimedTimezone) {
  const user = await getUser(login);
  const me = user.login.toLowerCase();
  const repos = await getRepos(user.login);
  const own = repos.filter((r) => !r.fork);
  const signals = [];

  // 1. Account age
  const ageDays = Math.floor((Date.now() - new Date(user.created_at)) / DAY);
  if (ageDays < 90) signals.push(signal(-15, 'bad', `GitHub account is only ${ageDays} days old`, 'Brand-new accounts are common in identity-fraud schemes.'));
  else if (ageDays < 365) signals.push(signal(-5, 'warn', `GitHub account is ${ageDays} days old`, 'Less than a year of public history.'));
  else signals.push(signal(5, 'good', `Account active for ${(ageDays / 365).toFixed(1)} years`, `Created ${user.created_at.slice(0, 10)}.`));

  // 2. Original work vs forks
  if (repos.length && !own.length) signals.push(signal(-15, 'bad', 'No original repositories', `All ${repos.length} public repositories are forks.`));
  else if (repos.length >= 5 && own.length / repos.length < 0.2) signals.push(signal(-5, 'warn', 'Mostly forked repositories', `${own.length} of ${repos.length} repositories are original.`));

  // 3. Bulk creation: many repos created on one day looks like a profile assembled for an application
  const byDay = {};
  for (const r of own) byDay[r.created_at.slice(0, 10)] = (byDay[r.created_at.slice(0, 10)] ?? 0) + 1;
  const [burstDay, burstCount] = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  if (burstCount >= 5 && burstCount / own.length >= 0.5) {
    signals.push(signal(-8, 'warn', `${burstCount} repositories created on ${burstDay}`, 'Over half the portfolio appeared in a single day, which is typical of a bulk import.'));
  }

  // 4. Commit authorship in the most recent original repos. Filter by author: popular projects
  // are often maintained by others now, so the latest commits alone would undercount the owner.
  const topRepos = own.filter((r) => r.size > 0).slice(0, 4);
  const repoStats = [];
  const myCommits = [];
  for (const r of topRepos) {
    const commits = await getRepoCommits(r.owner.login, r.name, { author: user.login }).catch(() => []);
    const mine = commits.filter((c) => c.author?.login?.toLowerCase() === me);
    repoStats.push({
      name: r.full_name,
      url: r.html_url,
      language: r.language,
      createdAt: r.created_at,
      pushedAt: r.pushed_at,
      byCandidate: mine.length,
    });
    for (const c of mine) {
      myCommits.push({
        owner: r.owner.login,
        repo: r.name,
        sha: c.sha,
        authorDate: new Date(c.commit.author.date),
        committerDate: new Date(c.commit.committer.date),
        repoCreated: new Date(r.created_at),
      });
    }
  }
  if (topRepos.length) {
    const where = `${topRepos.length} most recently active original repositories`;
    if (myCommits.length === 0) signals.push(signal(-12, 'bad', 'No commits linked to this account in its own repositories', `No commits in the ${where} are attributed to @${user.login}. The code may have been pushed from another identity.`));
    else if (myCommits.length < 5) signals.push(signal(-4, 'warn', `Only ${myCommits.length} commit(s) linked to this account`, `Checked the ${where}.`));
    else if (myCommits.length >= 15) signals.push(signal(5, 'good', `${myCommits.length} commits authored in own repositories`, `Found in the ${where} (up to 100 per repository).`));
  }

  // 5. Rewritten or backdated history: many commits share one committer timestamp but claim author dates months apart
  const clusters = {};
  for (const c of myCommits) {
    const k = `${c.repo}|${Math.round(c.committerDate / 120000)}`;
    (clusters[k] ??= []).push(c);
  }
  const rewritten = Object.values(clusters).find((g) => {
    if (g.length < 5) return false;
    const t = g.map((c) => +c.authorDate);
    return Math.max(...t) - Math.min(...t) > 30 * DAY;
  });
  if (rewritten) {
    signals.push(signal(-10, 'warn', `${rewritten.length} commits in ${rewritten[0].repo} were committed at the same moment`, 'Their author dates span more than a month. The history was rewritten or backdated in a single operation.'));
  }
  const preCreation = myCommits.filter((c) => c.authorDate < c.repoCreated - 7 * DAY);
  if (myCommits.length >= 5 && preCreation.length / myCommits.length > 0.6) {
    signals.push(signal(-4, 'info', 'Most commits predate their repository', 'The history was imported from elsewhere. This is legitimate when migrating hosts, but it cannot be verified on GitHub.'));
  }

  // 6. Timezone consistency: commit headers keep the author's local UTC offset
  const sample = myCommits.filter((_, i) => i % Math.max(1, Math.floor(myCommits.length / 12)) === 0).slice(0, 12);
  const offsets = (await mapLimit(sample, 4, (c) => getCommitUtcOffset(c.owner, c.repo, c.sha).then((o) => ({ o, d: c.authorDate }))))
    .filter((x) => x.o !== null);
  let timezone = null;
  if (offsets.length) {
    const counts = {};
    for (const { o } of offsets) counts[o] = (counts[o] ?? 0) + 1;
    const [dominant, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    timezone = { samples: offsets.length, dominantOffset: fmtOffset(Number(dominant)), dominantShare: n / offsets.length };
    if (claimedTimezone && isValidTimezone(claimedTimezone)) {
      const matches = offsets.filter(({ o, d }) => o === tzOffsetMinutes(claimedTimezone, d)).length;
      const expected = fmtOffset(tzOffsetMinutes(claimedTimezone, new Date()));
      timezone.claimed = claimedTimezone;
      timezone.matchShare = matches / offsets.length;
      if (offsets.length >= 3 && matches / offsets.length < 0.4) {
        signals.push(signal(-12, 'bad', `Commits come from ${timezone.dominantOffset}, but the candidate claims ${claimedTimezone}`, `Only ${matches} of ${offsets.length} sampled commits match ${expected}. This mismatch is a known pattern in remote-worker identity fraud. Travel or a misconfigured machine clock can also cause it.`));
      } else if (matches / offsets.length >= 0.6) {
        signals.push(signal(5, 'good', `Commit timezones match the claimed location (${claimedTimezone})`, `${matches} of ${offsets.length} sampled commits match.`));
      } else {
        signals.push(signal(0, 'info', 'Commit timezones are mixed', `${matches} of ${offsets.length} sampled commits match ${claimedTimezone}.`));
      }
    }
  }

  return {
    analyzedAt: new Date().toISOString(),
    profile: {
      login: user.login,
      name: user.name,
      url: user.html_url,
      avatar: user.avatar_url,
      createdAt: user.created_at,
      followers: user.followers,
      publicRepos: user.public_repos,
      location: user.location,
    },
    facts: { ageDays, repos: repos.length, originalRepos: own.length, commitsByCandidate: myCommits.length },
    repos: repoStats,
    timezone,
    signals,
  };
}
