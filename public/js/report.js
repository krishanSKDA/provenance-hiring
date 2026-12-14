import { $, esc, api, copyButton } from './common.js';

const id = location.pathname.split('/').pop();
const BAND_CLASS = { Verified: 'verified', 'Needs review': 'review', 'High risk': 'risk', Provisional: 'provisional' };
const STATUS = { invited: 'Waiting for the candidate', identity_checked: 'Account checked', in_progress: 'Live task in progress', grading: 'Grading', completed: 'Completed' };
const PENDING = {
  identity: 'waiting for the candidate',
  history: 'reading commit history',
  recall: 'waiting for the candidate',
  live: 'waiting for the candidate',
  session: 'recorded during the live task',
};
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');
const fmtCode = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
let stamped = false;

// ---------- The seal ----------
function seal(t) {
  const cls = BAND_CLASS[t.band] ?? 'provisional';
  const words = { 'Needs review': ['Needs', 'review'], 'High risk': ['High', 'risk'] }[t.band] ?? [t.band];
  const animate = t.complete && !stamped;
  if (t.complete) stamped = true;
  const wordY = words.length === 2 ? [78, 101] : [91];
  return `<div class="seal ${cls}${animate ? ' stamp' : ''}" role="img" aria-label="${esc(t.band)}, score ${t.score} of 100">
    <svg viewBox="0 0 168 168" aria-hidden="true">
      <defs><path id="ring" d="M84,84 m-63,0 a63,63 0 1,1 126,0 a63,63 0 1,1 -126,0"/></defs>
      <circle cx="84" cy="84" r="80" fill="none" stroke="currentColor" stroke-width="3"/>
      <circle cx="84" cy="84" r="73.5" fill="none" stroke="currentColor" stroke-width="1"/>
      <circle cx="84" cy="84" r="52" fill="none" stroke="currentColor" stroke-width="1"/>
      <text class="ring-text"><textPath href="#ring" textLength="392" lengthAdjust="spacing">Provenance authorship record • checked on their own code •</textPath></text>
      ${words.map((w, i) => `<text class="word" x="84" y="${wordY[i]}" text-anchor="middle">${esc(w)}</text>`).join('')}
      <text class="num" x="84" y="${words.length === 2 ? 123 : 115}" text-anchor="middle">${t.score} of 100</text>
    </svg></div>`;
}

// ---------- The ledger: base, every adjustment, total ----------
function ledger(t) {
  const rows = [`<tr class="start"><td>Starting score</td><td class="amt">${t.base}</td></tr>`];
  for (const s of t.sections) {
    const state = s.error ? `<span class="pending">: could not run (${esc(s.error)})</span>` : !s.done ? `<span class="pending">: ${PENDING[s.id]}</span>` : '';
    rows.push(`<tr class="group"><td colspan="2">${esc(s.title)}${state}</td></tr>`);
    if (s.done && !s.error && !s.reasons.length) rows.push('<tr class="reason"><td class="detail">No notable signals.</td><td class="amt info">0</td></tr>');
    for (const r of s.reasons) {
      rows.push(`<tr class="reason"><td><div class="label">${esc(r.label)}</div>${r.detail ? `<div class="detail">${esc(r.detail)}</div>` : ''}</td>
        <td class="amt ${r.severity}">${signed(r.impact)}</td></tr>`);
    }
  }
  const raw = t.base + t.sections.flatMap((s) => s.reasons).reduce((a, r) => a + r.impact, 0);
  if (raw !== t.score) rows.push(`<tr class="reason"><td class="detail">The sum is ${raw}; scores are kept between 0 and 100.</td><td></td></tr>`);
  rows.push(`<tr class="total"><td>${t.complete ? 'Score' : 'Score so far'}</td><td class="amt">${t.score}</td></tr>`);
  return `<table class="ledger">${rows.join('')}</table>`;
}

// ---------- Evidence ----------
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

const KIND = { dependency: 'Dependency', file: 'File location', function: 'Function', repo: 'Repository', commit: 'Commit' };

function recallSection(r) {
  if (!r || r.skipped || !r.questions?.length) return '';
  const rows = r.questions.map((q) => {
    const a = q.response;
    let result = '<span class="muted">not asked yet</span>';
    if (q.servedAt && !a) result = '<span class="muted">answering now</span>';
    if (a) {
      const secs = `${(a.ms / 1000).toFixed(1)} s`;
      if (a.timedOut) result = '<span class="pill bad">Ran out of time</span>';
      else if (a.choice < 0) result = `<span class="pill">Didn't remember</span><div class="small muted">${secs}</div>`;
      else if (a.correct) result = `<span class="pill good">Correct</span><div class="small muted">${secs}</div>`;
      else result = `<span class="pill bad">Wrong</span><div class="small muted">${secs}, picked <span class="${q.mono ? 'mono' : ''}">${esc(q.options[a.choice])}</span></div>`;
      if (a.blurred) result += '<div class="small" style="color:var(--review)">Left the window</div>';
    }
    return `<tr><td><div class="small muted">${KIND[q.kind] ?? esc(q.kind)}</div>${fmtCode(q.prompt)}</td>
      <td class="${q.mono ? 'mono' : ''}">${esc(q.options[q.answer])}</td><td>${result}</td></tr>`;
  });
  return `<section class="section"><h2>Rapid recall</h2>
    <p class="lede">Wrong options come from the candidate's own code (other folders, files and repositories), so the right answer never stands out by style. ${r.timeLimitSec} seconds per question, timed by the server.</p>
    <table class="rc-table small"><thead><tr><th>Question</th><th>Right answer</th><th>Candidate</th></tr></thead><tbody>${rows.join('')}</tbody></table></section>`;
}

function liveSection(v) {
  const t = v.task;
  if (!t) return '';
  const g = v.grading;
  const bugIdx = t.bugLine - t.startLine;
  const codeView = v.submission
    ? diffLines(t.buggySnippet.split('\n'), v.submission.code.replace(/\r\n/g, '\n').split('\n'))
        .map((d) => `<div class="${d.t === '+' ? 'add' : d.t === '-' ? 'del' : ''} ${d.ai === bugIdx ? 'bugline' : ''}">${d.t} ${esc(d.s)}</div>`).join('')
    : t.buggySnippet.split('\n').map((s, i) => `<div class="${i === bugIdx ? 'bugline' : ''}">  ${esc(s)}</div>`).join('');
  const secs = v.submission ? Math.round(v.submission.durationMs / 1000) : null;
  return `<section class="section"><h2>Live task</h2>
    <dl class="kv">
      <dt>Source</dt><dd><a href="${esc(t.fileUrl)}" target="_blank" rel="noopener" class="mono">${esc(t.repo)}/${esc(t.path)}</a>
        ${t.fileAuthoredByCandidate ? '<span class="pill good">candidate committed to this file</span>' : '<span class="pill warn">authorship of this file unconfirmed</span>'}</dd>
      <dt>Built by</dt><dd>${t.generator === 'fallback' ? 'Rule-based mutation (no AI model was available)' : `${esc(t.generatorLabel ?? 'Claude')}, which chose the function and the bug`}</dd>
      <dt>Injected bug</dt><dd>${esc(t.bugDescription)} <span class="muted">Marked with an amber bar below.</span></dd>
      <dt>Hint shown</dt><dd>${esc(t.hint)}</dd>
      ${secs !== null ? `<dt>Time taken</dt><dd>${Math.floor(secs / 60)} min ${secs % 60} s of ${t.timeLimitSec / 60} min</dd>` : ''}
      ${g ? `<dt>Result</dt><dd>${g.fixCorrect ? '<span class="pill good">Fixed</span>' : '<span class="pill bad">Not fixed</span>'} <span class="muted">checked by ${esc(g.fixMethod)}</span></dd>` : ''}
    </dl>
    <div class="diff mt">${codeView}</div>
    <h3 class="mt">Design question</h3>
    <p>${esc(t.question)}</p>
    ${v.submission ? `<div class="quote">${esc(v.submission.explanation) || '<span class="muted">No answer given.</span>'}</div>` : ''}
    ${g ? `<p class="small muted mt">Scored ${g.explanationScore} of 5 by ${esc(g.explanationMethod)}. ${esc(g.explanationFeedback ?? '')}</p>` : ''}
    <details><summary class="small muted">What a good answer covers</summary><p class="small">${esc(t.rubric)}</p></details>
  </section>`;
}

function sessionSection(t) {
  if (!t) return '';
  const cv = t.ikiMean ? (t.ikiStd / t.ikiMean).toFixed(2) : 'not enough typing';
  return `<section class="section"><h2>Session</h2>
    <p class="lede">Counts only. No video, audio or keystroke log was recorded.</p>
    <dl class="kv">
      <dt>Keystrokes</dt><dd>${t.keystrokes}</dd>
      <dt>Pasted into the code</dt><dd>${t.codePasteChars} characters, largest paste ${t.largestPaste}</dd>
      <dt>Pasted into the answer</dt><dd>${t.explanationPasteChars} characters</dd>
      <dt>Typed without keystrokes</dt><dd>${t.untypedInsertChars} characters</dd>
      <dt>Left the window</dt><dd>${t.blurCount} times, ${Math.round(t.hiddenMs / 1000)} s away</dd>
      <dt>First keystroke</dt><dd>${t.firstKeyMs == null ? 'none' : `${Math.round(t.firstKeyMs / 1000)} s after the start`}</dd>
      <dt>Typing rhythm variation</dt><dd>${cv} <span class="muted">(people usually type above 0.5)</span></dd>
    </dl></section>`;
}

function githubSection(h) {
  if (!h || h.error) return '';
  const p = h.profile;
  const tz = h.timezone;
  return `<section class="section"><h2>GitHub account</h2>
    <div class="profile"><img src="${esc(p.avatar)}" alt="" width="44" height="44">
      <div><a href="${esc(p.url)}" target="_blank" rel="noopener"><b>@${esc(p.login)}</b></a>${p.name ? ` ${esc(p.name)}` : ''}
      <div class="small muted">Joined ${esc(p.createdAt.slice(0, 10))}, ${p.publicRepos} public repositories${p.location ? `, ${esc(p.location)}` : ''}</div></div></div>
    <table class="small mt"><thead><tr><th>Recent original repository</th><th>Commits by candidate</th></tr></thead><tbody>
      ${h.repos.map((r) => `<tr><td><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.name)}</a> <span class="muted">${esc(r.language ?? '')}</span></td><td>${r.byCandidate >= 100 ? '100+' : r.byCandidate}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">None</td></tr>'}
    </tbody></table>
    ${tz ? `<p class="small mt">Commits are mostly made from <b>${esc(tz.dominantOffset)}</b> (${Math.round(tz.dominantShare * 100)}% of ${tz.samples} sampled).${tz.claimed ? ` ${Math.round(tz.matchShare * 100)}% match the stated location, ${esc(tz.claimed)}.` : ''}</p>` : ''}
  </section>`;
}

function workflowSection(v) {
  const l = v.links;
  const md = `[![Provenance](${l.badgeUrl})](${l.reportUrl})`;
  const ats = v.ats ? (v.ats.sent ? `Sent to the ATS webhook (HTTP ${v.ats.status}).` : `Not sent to an ATS${v.ats.error ? `: ${esc(v.ats.error)}` : ': no webhook is set up'}.`) : 'Sent to your ATS webhook when the candidate finishes.';
  return `<section class="section"><h2>Use in your hiring process</h2>
    <div class="row"><a class="btn sm" href="${esc(l.inviteUrl)}">Download calendar invite</a>
      <a class="btn sm" href="${esc(l.atsUrl)}" target="_blank" rel="noopener">Open ATS data (JSON)</a>
      <button class="btn sm" id="copyCandidate">Copy candidate link</button></div>
    <p class="small muted mt">${ats}</p>
    <label>Status badge for an ATS note, DevSpot profile or README</label>
    <img src="${esc(l.badgeUrl)}?t=${Date.now()}" alt="Provenance status badge">
    <div class="copy mt"><input readonly value="${esc(md)}" aria-label="Badge markdown"><button class="btn sm" id="copyBadge">Copy</button></div>
    <div class="row mt"><button class="btn sm ghost" id="reanalyze">Check commit history again</button>
      <button class="btn sm ghost danger" id="deleteBtn">Delete this candidate's data</button></div>
  </section>`;
}

// ---------- Page ----------
function render(v) {
  const t = v.trust;
  const c = v.candidate;
  const facts = [
    `<span>${esc(STATUS[v.status] ?? v.status)}</span>`,
    c.claimedTimezone ? `<span>Says they are in ${esc(c.claimedTimezone)}</span>` : '',
    v.demoAccount ? '<span class="pill warn">Demo account with simulated GitHub data</span>' : '',
  ].join('');
  const evidence = recallSection(v.recall) + liveSection(v) + sessionSection(v.telemetry);

  $('#report').innerHTML = `
    <article class="record">
      <header class="record-head">
        <div>
          <h1>${esc(c.name)}</h1>
          <p class="who">@${esc(c.githubLogin)}${c.role ? `, ${esc(c.role)}` : ''}</p>
          <div class="facts">${facts}</div>
          ${t.cap ? `<div class="notice warn small mt">${esc(t.cap)}</div>` : ''}
        </div>
        ${seal(t)}
      </header>
      <div class="record-body">
        <section><h2>How the score adds up</h2>${ledger(t)}</section>
        <aside>${githubSection(v.history)}${workflowSection(v)}</aside>
      </div>
    </article>
    ${evidence ? `<article class="record"><div style="padding:2rem 2.5rem 2.25rem">${evidence}</div></article>` : ''}`;

  copyButton($('#copyCandidate'), v.links.candidateUrl);
  copyButton($('#copyBadge'), `[![Provenance](${v.links.badgeUrl})](${v.links.reportUrl})`);
  $('#reanalyze').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Checking commit history…';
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
