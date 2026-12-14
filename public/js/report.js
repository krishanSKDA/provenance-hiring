import { $, esc, api, copyButton } from './common.js';

const id = location.pathname.split('/').pop();
const COLORS = { Verified: 'var(--good)', 'Needs review': 'var(--warn)', 'High risk': 'var(--bad)', Provisional: 'var(--muted)' };
const STATUS = { invited: 'Invited', identity_checked: 'Account checked', in_progress: 'Task in progress', grading: 'Grading', completed: 'Completed' };

function gauge(score, band) {
  const r = 74;
  const c = 2 * Math.PI * r;
  return `<div class="gauge"><svg width="170" height="170" viewBox="0 0 170 170">
    <circle cx="85" cy="85" r="${r}" fill="none" stroke="var(--line)" stroke-width="12"/>
    <circle cx="85" cy="85" r="${r}" fill="none" stroke="${COLORS[band]}" stroke-width="12" stroke-linecap="round"
      stroke-dasharray="${(c * score) / 100} ${c}"/></svg>
    <div class="val"><div><b>${score}</b><span class="muted small">/ 100</span></div></div></div>`;
}

const reasonList = (reasons) =>
  reasons.length
    ? `<ul class="reasons">${reasons
        .map((r) => `<li><span class="impact ${r.severity}">${r.impact > 0 ? '+' : ''}${r.impact}</span>
          <div><div class="label">${esc(r.label)}</div><div class="detail">${esc(r.detail)}</div></div></li>`)
        .join('')}</ul>`
    : '';

const PENDING = {
  identity: 'Waiting for the candidate to complete the account check.',
  history: 'Analyzing public commit history…',
  recall: 'Waiting for the candidate to answer the recall questions.',
  live: 'Waiting for the candidate to complete the live task.',
  session: 'Session signals appear after the live task.',
};

function sectionCard(s) {
  let body = reasonList(s.reasons);
  if (s.error) body = `<div class="notice bad">${esc(s.error)}</div>`;
  else if (!s.done) body = `<p class="muted">${PENDING[s.id]}</p>`;
  else if (!s.reasons.length) body = '<p class="muted">No notable signals.</p>';
  const sum = s.reasons.reduce((a, r) => a + r.impact, 0);
  return `<section class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(s.title)}</h2>
    ${s.done ? `<span class="impact ${sum > 0 ? 'good' : sum < 0 ? 'bad' : 'info'}">${sum > 0 ? '+' : ''}${sum}</span>` : '<span class="pill">pending</span>'}</div>
    <div class="mt">${body}</div></section>`;
}

// Line diff (LCS) between the snippet shown to the candidate and what they submitted.
function diffLines(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push({ t: ' ', s: a[i], ai: i++, bj: j++ });
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: '-', s: a[i], ai: i++ });
    else out.push({ t: '+', s: b[j++] });
  }
  while (i < n) out.push({ t: '-', s: a[i], ai: i++ });
  while (j < m) out.push({ t: '+', s: b[j++] });
  return out;
}

function liveCard(v) {
  const t = v.task;
  if (!t) return '';
  const g = v.grading;
  const bugIdx = t.bugLine - t.startLine;
  let codeView;
  if (v.submission) {
    codeView = diffLines(t.buggySnippet.split('\n'), v.submission.code.replace(/\r\n/g, '\n').split('\n'))
      .map((d) => `<div class="${d.t === '+' ? 'add' : d.t === '-' ? 'del' : ''} ${d.ai === bugIdx ? 'bugline' : ''}">${d.t} ${esc(d.s)}</div>`)
      .join('');
  } else {
    codeView = t.buggySnippet.split('\n').map((s, i) => `<div class="${i === bugIdx ? 'bugline' : ''}">  ${esc(s)}</div>`).join('');
  }
  const secs = v.submission ? Math.round(v.submission.durationMs / 1000) : null;
  return `<section class="card">
    <h2>Live task: what the candidate saw and changed</h2>
    <dl class="kv">
      <dt>Source</dt><dd><a href="${esc(t.fileUrl)}" target="_blank" rel="noopener" class="mono">${esc(t.repo)}/${esc(t.path)}</a>
        ${t.fileAuthoredByCandidate ? '<span class="pill good">candidate committed to this file</span>' : '<span class="pill warn">file authorship unconfirmed</span>'}</dd>
      <dt>Task built by</dt><dd>${t.generator === 'claude' ? 'Claude (it chose the function and the bug)' : 'Deterministic mutation (fallback)'}</dd>
      <dt>Injected bug</dt><dd>${esc(t.bugDescription)} <span class="muted small">(orange bar in the diff)</span></dd>
      <dt>Candidate hint</dt><dd>${esc(t.hint)}</dd>
      ${secs !== null ? `<dt>Time taken</dt><dd>${Math.floor(secs / 60)}m ${secs % 60}s of ${t.timeLimitSec / 60}m</dd>` : ''}
      ${g ? `<dt>Fix result</dt><dd>${g.fixCorrect ? '<span class="pill good">fixed</span>' : '<span class="pill bad">not fixed</span>'} <span class="muted small">${esc(g.outcome.replace('_', ' '))} · ${esc(g.fixMethod)}</span></dd>` : ''}
    </dl>
    <div class="diff mt">${codeView}</div>
    <h3 class="mt" style="font-size:1rem">Design question</h3>
    <p>${esc(t.question)}</p>
    ${v.submission ? `<div class="quote">${esc(v.submission.explanation) || '<span class="muted">(no answer)</span>'}</div>` : ''}
    ${g ? `<p class="small muted">Scored ${g.explanationScore}/5 by ${esc(g.explanationMethod)}. ${esc(g.explanationFeedback ?? '')}</p>` : ''}
    <details class="mt"><summary class="muted small">Grader rubric</summary><p class="small">${esc(t.rubric)}</p></details>
  </section>`;
}

const KIND = { dependency: 'Dependency', file: 'File location', function: 'Function', repo: 'Repository', commit: 'Commit' };
const fmtCode = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

function recallCard(r) {
  if (!r || r.skipped || !r.questions?.length) return '';
  const rows = r.questions.map((q) => {
    const a = q.response;
    let result = '<span class="pill">not asked yet</span>';
    if (q.servedAt && !a) result = '<span class="pill">answering…</span>';
    if (a) {
      const secs = `${(a.ms / 1000).toFixed(1)}s`;
      result = a.timedOut
        ? '<span class="pill bad">ran out of time</span>'
        : a.choice < 0
          ? `<span class="pill">didn't remember</span> <span class="muted small">${secs}</span>`
          : a.correct
            ? `<span class="pill good">correct</span> <span class="small ${a.ms > 12000 ? 'muted' : ''}">${secs}</span>`
            : `<span class="pill bad">wrong</span> <span class="muted small">${secs}</span><div class="small muted mt">picked <span class="${q.mono ? 'mono' : ''}">${esc(q.options[a.choice])}</span></div>`;
      if (a.blurred) result += ' <span class="pill warn">left window</span>';
    }
    return `<tr><td><div class="muted small">${KIND[q.kind] ?? q.kind}</div>${fmtCode(q.prompt)}</td>
      <td class="${q.mono ? 'mono' : ''}">${esc(q.options[q.answer])}</td><td>${result}</td></tr>`;
  });
  return `<section class="card"><h2>Rapid recall: questions about their own repositories</h2>
    <p class="small muted">Decoy answers come from the candidate's own code (other folders, files and repositories), so the right answer never stands out by style. ${r.timeLimitSec}s per question; the server times every answer.</p>
    <table class="rc-table small mt"><thead><tr><th>Question</th><th>Correct answer</th><th>Candidate</th></tr></thead><tbody>${rows.join('')}</tbody></table>
  </section>`;
}

function historyCard(h) {
  if (!h || h.error) return '';
  const p = h.profile;
  const tz = h.timezone;
  return `<section class="card">
    <h2>GitHub evidence</h2>
    <div class="row"><img src="${esc(p.avatar)}" alt="" width="44" height="44" style="border-radius:50%">
      <div><a href="${esc(p.url)}" target="_blank" rel="noopener"><b>@${esc(p.login)}</b></a> ${p.name ? esc(p.name) : ''}
      <div class="muted small">Joined ${esc(p.createdAt.slice(0, 10))} · ${p.publicRepos} public repos · ${p.followers} followers${p.location ? ' · ' + esc(p.location) : ''}</div></div></div>
    <table class="mt small"><thead><tr><th>Recent original repo</th><th>Language</th><th>Commits by candidate</th></tr></thead><tbody>
      ${h.repos.map((r) => `<tr><td><a href="${esc(r.url)}" target="_blank" rel="noopener" class="mono">${esc(r.name)}</a></td><td>${esc(r.language ?? '-')}</td><td>${r.byCandidate >= 100 ? '100+' : r.byCandidate}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}
    </tbody></table>
    ${tz ? `<p class="small mt">Commit timezone: mostly <b class="mono">${esc(tz.dominantOffset)}</b> (${Math.round(tz.dominantShare * 100)}% of ${tz.samples} sampled commits)${tz.claimed ? `. Stated location: <b>${esc(tz.claimed)}</b>, ${Math.round(tz.matchShare * 100)}% match.` : '.'}</p>` : ''}
  </section>`;
}

function telemetryCard(t) {
  if (!t) return '';
  const cv = t.ikiMean ? (t.ikiStd / t.ikiMean).toFixed(2) : '-';
  return `<section class="card"><h2>Session telemetry <span class="muted small">(aggregates only)</span></h2>
    <dl class="kv">
      <dt>Keystrokes</dt><dd>${t.keystrokes}</dd>
      <dt>Pastes</dt><dd>${t.pasteCount} (code: ${t.codePasteChars} chars, largest ${t.largestPaste}; answer: ${t.explanationPasteChars} chars)</dd>
      <dt>Text inserted without keystrokes</dt><dd>${t.untypedInsertChars} chars</dd>
      <dt>Left the window</dt><dd>${t.blurCount}× · ${Math.round(t.hiddenMs / 1000)}s away</dd>
      <dt>First keystroke</dt><dd>${t.firstKeyMs == null ? '-' : Math.round(t.firstKeyMs / 1000) + 's after start'}</dd>
      <dt>Typing rhythm variation</dt><dd>${cv} <span class="muted small">(${t.ikiSamples} intervals; human typing is usually above 0.5)</span></dd>
    </dl></section>`;
}

function integrationCard(v) {
  const l = v.links;
  const md = `[![Provenance](${l.badgeUrl})](${l.reportUrl})`;
  return `<section class="card"><h2>Hiring workflow</h2>
    <div class="row"><a class="btn sm" href="${esc(l.inviteUrl)}">Calendar invite (.ics)</a>
      <a class="btn sm" href="${esc(l.atsUrl)}" target="_blank" rel="noopener">ATS JSON</a>
      <button class="btn sm" id="copyCandidate">Copy candidate link</button>
      <button class="btn sm" id="reanalyze">Re-run history analysis</button>
      <button class="btn sm danger" id="deleteBtn">Delete all candidate data</button></div>
    <p class="small muted mt">ATS webhook: ${v.ats ? (v.ats.sent ? `delivered (HTTP ${v.ats.status})` : `not sent${v.ats.error ? ` (${esc(v.ats.error)})` : ' (ATS_WEBHOOK_URL not set)'}`) : 'fires when the candidate submits'}</p>
    <label>Verified proof-of-work badge (for an ATS note, DevSpot profile or README)</label>
    <div class="row"><img src="${esc(l.badgeUrl)}?t=${Date.now()}" alt="badge"></div>
    <div class="copy mt"><input readonly value="${esc(md)}"><button class="btn sm" id="copyBadge">Copy</button></div>
  </section>`;
}

function render(v) {
  const t = v.trust;
  const c = v.candidate;
  $('#report').innerHTML = `
    <section class="card report-head">
      ${gauge(t.score, t.band)}
      <div>
        <div class="band" style="color:${COLORS[t.band]}">${esc(t.band)}</div>
        <h1 style="margin:.2rem 0">${esc(c.name)}</h1>
        <div class="muted">@${esc(c.githubLogin)}${c.role ? ' · ' + esc(c.role) : ''}${c.claimedTimezone ? ' · states location: ' + esc(c.claimedTimezone) : ''} · <span class="pill">${esc(STATUS[v.status] ?? v.status)}</span>${v.demoAccount ? ' <span class="pill warn" title="Fictional account: GitHub data is built into demo mode">demo account · simulated GitHub data</span>' : ''}</div>
        ${t.cap ? `<div class="notice warn small mt">${esc(t.cap)}</div>` : ''}
        ${!t.complete ? '<p class="small muted">This score is provisional: it uses the checks completed so far. It is final when every section is done.</p>' : ''}
        <h3 class="mt" style="font-size:.95rem">Why this score <span class="muted small">(base ${t.base}, then every adjustment below)</span></h3>
        ${reasonList(t.topReasons) || '<p class="muted small">No signals yet.</p>'}
      </div>
    </section>
    <div class="sections mt">${t.sections.map(sectionCard).join('')}</div>
    <div class="sections mt">
      <div>${recallCard(v.recall) ? recallCard(v.recall) + '<div style="height:1.25rem"></div>' : ''}${liveCard(v)}${telemetryCard(v.telemetry) ? '<div style="height:1.25rem"></div>' + telemetryCard(v.telemetry) : ''}</div>
      <div>${historyCard(v.history)}<div style="height:1.25rem"></div>${integrationCard(v)}</div>
    </div>`;

  copyButton($('#copyCandidate'), v.links.candidateUrl);
  copyButton($('#copyBadge'), `[![Provenance](${v.links.badgeUrl})](${v.links.reportUrl})`);
  $('#reanalyze').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Analyzing…';
    await api(`/api/verifications/${id}/reanalyze`, { method: 'POST' }).catch(() => {});
    load();
  });
  $('#deleteBtn').addEventListener('click', async (e) => {
    if (e.target.dataset.armed !== '1') {
      e.target.dataset.armed = '1';
      e.target.textContent = 'Click again to delete permanently';
      return;
    }
    await api(`/api/verifications/${id}`, { method: 'DELETE' });
    location.href = '/';
  });
}

let lastJson = '';
async function load() {
  try {
    const v = await api(`/api/verifications/${id}/report`);
    $('#loading').hidden = true;
    $('#report').hidden = false;
    const json = JSON.stringify(v);
    if (json !== lastJson && !document.activeElement?.closest?.('#report input, #report button[data-armed]')) {
      lastJson = json;
      render(v);
    }
    const live = !(v.status === 'completed' && v.history);
    $('#live').hidden = !live;
    if (live) setTimeout(load, 4000);
  } catch (err) {
    $('#loading').hidden = true;
    $('#fatal').hidden = false;
    $('#fatal').textContent = err.message;
  }
}

load();
