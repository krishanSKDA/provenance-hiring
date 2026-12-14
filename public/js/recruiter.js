import { $, esc, api, bandClass, copyButton } from './common.js';

const STATUS = {
  invited: 'Link sent',
  identity_checked: 'Account checked',
  in_progress: 'Doing the live task',
  grading: 'Grading',
  completed: 'Finished',
};
const EMPTY = '<tr><td colspan="4" class="empty">No candidates yet. Create a link on the left and send it to your first candidate.</td></tr>';

try {
  const zones = Intl.supportedValuesOf('timeZone');
  $('#tzlist').innerHTML = zones.map((z) => `<option value="${esc(z)}">`).join('');
} catch { /* older browsers: free text still works */ }

async function health() {
  try {
    const h = await api('/api/health');
    const parts = [
      h.llm.state === 'disabled' ? 'Claude is off, using rule-based grading' : `Grading with Claude (${h.llm.model})`,
      h.githubToken ? 'GitHub token set' : 'No GitHub token (60 requests an hour)',
    ];
    $('#health').textContent = parts.join('. ');
    if (h.demo) showDemo(h.demo.presets);
  } catch {
    $('#health').textContent = 'The server is not responding.';
    $('#health').style.color = 'var(--risk)';
  }
}

function showDemo(presets) {
  $('#demoBar').hidden = false;
  $('#demoPresets').innerHTML = presets
    .map((p, i) => `<button type="button" class="btn demo-preset" data-i="${i}">
      <span><b>@${esc(p.login)}</b>, says they are in ${esc(p.claimedTimezone)}<br><span class="small muted">${esc(p.story)}</span></span></button>`)
    .join('');
  $('#demoPresets').querySelectorAll('[data-i]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = presets[Number(b.dataset.i)];
      $('#candidateName').value = p.candidateName;
      $('#githubLogin').value = p.login;
      $('#role').value = p.role;
      $('#claimedTimezone').value = p.claimedTimezone;
      $('#createForm button[type=submit]').focus();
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
    e.target.textContent = 'Delete all demo candidates';
    $('#created').hidden = true;
    $('#list').innerHTML = EMPTY;
  });
}

async function refresh() {
  const items = await api('/api/verifications').catch(() => null);
  if (!items) return;
  if (!items.length) {
    $('#list').innerHTML = EMPTY;
    return;
  }
  $('#list').innerHTML = items
    .map((v) => {
      const result = v.complete
        ? `<span class="verdict"><span class="score">${v.score}</span><span class="pill ${bandClass(v.band)}">${esc(v.band)}</span></span>`
        : `<span class="verdict" title="Uses only the checks finished so far"><span class="score" style="color:var(--faint)">${v.score}</span><span class="small muted">so far</span></span>`;
      return `<tr>
        <td><b>${esc(v.candidate.name)}</b><span class="small muted">@${esc(v.candidate.githubLogin)}${v.candidate.role ? `, ${esc(v.candidate.role)}` : ''}</span></td>
        <td class="small">${esc(STATUS[v.status] ?? v.status)}</td>
        <td>${result}</td>
        <td class="actions"><a class="btn sm primary" href="/r/${esc(v.id)}">Open report</a>
          <button class="btn sm ghost" data-copy="${esc(v.candidateUrl)}">Copy link</button></td></tr>`;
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
        <p><b>Link created for ${esc(form.candidateName)}.</b> Send it to the candidate, or attach the calendar invite to the interview.</p>
        <div class="copy"><input readonly value="${esc(r.candidateUrl)}" aria-label="Candidate link"><button class="btn sm" id="copyNew">Copy</button></div>
        <div class="row mt"><a class="btn sm primary" href="/r/${esc(r.id)}">Open report</a><a class="btn sm" href="${esc(r.inviteUrl)}">Download calendar invite</a></div>
        <p class="small muted mt">The commit-history check has already started. Its results appear in the report before the candidate begins.</p>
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
