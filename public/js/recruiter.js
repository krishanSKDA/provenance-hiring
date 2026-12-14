import { $, esc, api, bandClass, copyButton } from './common.js';

const STATUS = {
  invited: 'Invited',
  identity_checked: 'Account checked',
  in_progress: 'Task in progress',
  grading: 'Grading',
  completed: 'Completed',
};

try {
  const zones = Intl.supportedValuesOf('timeZone');
  $('#tzlist').innerHTML = zones.map((z) => `<option value="${esc(z)}">`).join('');
} catch { /* older browsers: free text still works */ }

async function health() {
  try {
    const h = await api('/api/health');
    const llm = h.llm.state === 'disabled' ? 'Claude off' : `Claude: ${h.llm.model}`;
    $('#health').textContent = `${llm} · GitHub ${h.githubToken ? 'token' : 'anonymous'}`;
    $('#health').className = `pill ${h.llm.state === 'disabled' ? 'warn' : 'good'}`;
    if (h.demo) showDemo(h.demo.presets);
  } catch {
    $('#health').textContent = 'server offline';
    $('#health').className = 'pill bad';
  }
}

function showDemo(presets) {
  $('#demoBar').hidden = false;
  $('#health').textContent += ' · DEMO MODE';
  $('#demoPresets').innerHTML = presets
    .map((p, i) => `<button type="button" class="btn sm demo-preset" data-i="${i}">
      <span><b>@${esc(p.login)}</b> <span class="muted">· ${esc(p.claimedTimezone)}</span><br><span class="small muted" style="font-weight:400">${esc(p.story)}</span></span></button>`)
    .join('');
  $('#demoPresets').querySelectorAll('[data-i]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = presets[Number(b.dataset.i)];
      $('#candidateName').value = p.candidateName;
      $('#githubLogin').value = p.login;
      $('#role').value = p.role;
      $('#claimedTimezone').value = p.claimedTimezone;
      $('#candidateName').focus();
    }),
  );
  $('#demoReset').addEventListener('click', async (e) => {
    if (e.target.dataset.armed !== '1') {
      e.target.dataset.armed = '1';
      e.target.textContent = 'Click again to delete every demo candidate';
      return;
    }
    await api('/api/demo/reset', { method: 'POST' });
    e.target.dataset.armed = '';
    e.target.textContent = 'Reset demo (delete all demo candidates)';
    $('#created').hidden = true;
    $('#list').innerHTML = '<tr><td colspan="4" class="muted">No verifications yet.</td></tr>';
  });
}

async function refresh() {
  const items = await api('/api/verifications').catch(() => null);
  if (!items) return;
  if (!items.length) return;
  $('#list').innerHTML = items
    .map((v) => {
      const trust = v.complete
        ? `<span class="pill ${bandClass(v.band)}"><span class="score">${v.score}</span> ${esc(v.band)}</span>`
        : `<span class="pill" title="Provisional score from account and history checks only"><span class="score">${v.score}</span> provisional</span>`;
      return `<tr>
        <td><b>${esc(v.candidate.name)}</b><div class="muted small">@${esc(v.candidate.githubLogin)}${v.candidate.role ? ' · ' + esc(v.candidate.role) : ''}</div></td>
        <td><span class="pill">${esc(STATUS[v.status] ?? v.status)}</span></td>
        <td>${trust}</td>
        <td class="row" style="justify-content:flex-end">
          <button class="btn sm ghost" data-copy="${esc(v.candidateUrl)}">Copy candidate link</button>
          <a class="btn sm ghost" href="${esc(v.inviteUrl)}">Invite .ics</a>
          <a class="btn sm" href="/r/${esc(v.id)}">Report</a>
        </td></tr>`;
    })
    .join('');
  $('#list').querySelectorAll('[data-copy]').forEach((b) => copyButton(b, b.dataset.copy));
}

$('#createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = Object.fromEntries(new FormData(e.target));
  if (form.interviewAt) form.interviewAt = new Date(form.interviewAt).toISOString();
  $('#formError').hidden = true;
  try {
    const r = await api('/api/verifications', { method: 'POST', body: form });
    $('#created').hidden = false;
    $('#created').innerHTML = `
      <div class="notice">
        <b>Verification created.</b> Send the candidate this link, or attach the calendar invite to the interview:
        <div class="copy mt"><input readonly value="${esc(r.candidateUrl)}"><button class="btn sm" id="copyNew">Copy</button></div>
        <div class="row mt"><a class="btn sm" href="${esc(r.inviteUrl)}">Download invite (.ics)</a><a class="btn sm" href="/r/${esc(r.id)}">Open report</a></div>
        <p class="muted small" style="margin-bottom:0">The commit-history analysis has already started. Its findings appear in the report before the candidate begins the task.</p>
      </div>`;
    copyButton($('#copyNew'), r.candidateUrl);
    e.target.reset();
    refresh();
  } catch (err) {
    $('#formError').textContent = err.message;
    $('#formError').hidden = false;
  }
});

health();
refresh();
setInterval(refresh, 5000);
