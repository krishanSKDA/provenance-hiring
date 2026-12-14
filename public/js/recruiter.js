import { $, esc, api, bandClass, copyButton } from './common.js';

const STATUS = {
  invited: 'Link sent',
  identity_checked: 'Account checked',
  in_progress: 'Doing the live task',
  grading: 'Grading',
  completed: 'Finished',
};
const RESULTS = [
  ['', 'All'],
  ['Verified', 'Verified'],
  ['Needs review', 'Needs review'],
  ['High risk', 'High risk'],
  ['Provisional', 'Not finished'],
];

// List state lives in the address bar, so a refresh or a shared link keeps the same view.
const params = new URLSearchParams(location.search);
const view = { q: params.get('q') ?? '', result: params.get('result') ?? '', stage: params.get('stage') ?? '', page: Number(params.get('page')) || 1 };

try {
  const zones = Intl.supportedValuesOf('timeZone');
  $('#tzlist').innerHTML = zones.map((z) => `<option value="${esc(z)}">`).join('');
} catch { /* older browsers: free text still works */ }

async function health() {
  try {
    const h = await api('/api/health');
    const parts = [
      h.llm.state === 'disabled' ? 'No OpenAI key, using rule-based grading' : `Grading with OpenAI ${h.llm.model}`,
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
    .map((p, i) => `<button type="button" class="btn sm" data-i="${i}" title="${esc(p.story)}">@${esc(p.login)}</button>`)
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
    refresh();
  });
}

// ---------- Candidate list: search, filters, pagination ----------
function syncUrl() {
  const p = new URLSearchParams();
  if (view.q) p.set('q', view.q);
  if (view.result) p.set('result', view.result);
  if (view.stage) p.set('stage', view.stage);
  if (view.page > 1) p.set('page', String(view.page));
  history.replaceState(null, '', p.size ? `?${p}` : location.pathname);
}

const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function row(v) {
  const result = v.complete
    ? `<span class="verdict"><span class="score">${v.score}</span><span class="pill ${bandClass(v.band)}">${esc(v.band)}</span></span>`
    : `<span class="verdict" title="Uses only the checks finished so far"><span class="score" style="color:var(--faint)">${v.score}</span><span class="small muted">so far</span></span>`;
  return `<tr>
    <td><b>${esc(v.candidate.name)}</b><span class="small muted">@${esc(v.candidate.githubLogin)}${v.candidate.role ? `, ${esc(v.candidate.role)}` : ''}</span></td>
    <td class="small">${esc(STATUS[v.status] ?? v.status)}</td>
    <td>${result}</td>
    <td class="small muted">${esc(when(v.createdAt))}</td>
    <td class="actions"><a class="btn sm primary" href="/r/${esc(v.id)}">Open report</a>
      <button class="btn sm ghost" data-copy="${esc(v.candidateUrl)}">Copy link</button></td></tr>`;
}

let lastList = '';
async function refresh() {
  const p = new URLSearchParams({ page: String(view.page), pageSize: '10' });
  if (view.q) p.set('q', view.q);
  if (view.result) p.set('result', view.result);
  if (view.stage) p.set('stage', view.stage);
  const data = await api(`/api/verifications?${p}`).catch(() => null);
  if (!data) return;
  const json = JSON.stringify(data);
  if (json === lastList) return; // nothing changed: keep the DOM, and any hover or focus, as it is
  lastList = json;
  view.page = data.page;
  syncUrl();

  $('#totalAll').textContent = data.totalAll ? `(${data.totalAll})` : '';
  $('#resultFilter').innerHTML = RESULTS.map(([value, label]) => {
    const n = value ? data.counts[value] : data.counts.all;
    return `<button type="button" class="seg" data-result="${esc(value)}" aria-pressed="${view.result === value}">${label} <span class="count">${n}</span></button>`;
  }).join('');

  const filtered = view.q || view.result || view.stage;
  if (!data.items.length) {
    $('#list').innerHTML = `<tr><td colspan="5" class="empty">${
      data.totalAll === 0
        ? 'No candidates yet. Create a link above and send it to your first candidate.'
        : 'No candidates match. <button type="button" class="btn sm ghost" id="clearFilters">Clear search and filters</button>'
    }</td></tr>`;
    $('#clearFilters')?.addEventListener('click', clearFilters);
  } else {
    $('#list').innerHTML = data.items.map(row).join('');
    $('#list').querySelectorAll('[data-copy]').forEach((b) => copyButton(b, b.dataset.copy));
  }

  $('#pager').hidden = data.total === 0;
  const from = (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  $('#pageInfo').textContent = `Showing ${from} to ${to} of ${data.total}${filtered ? ' matching' : ''}. Page ${data.page} of ${data.pages}.`;
  $('#prevPage').disabled = data.page <= 1;
  $('#nextPage').disabled = data.page >= data.pages;
}

function update(changes) {
  Object.assign(view, changes);
  lastList = '';
  refresh();
}

function clearFilters() {
  $('#search').value = '';
  $('#stageFilter').value = '';
  update({ q: '', result: '', stage: '', page: 1 });
}

let searchTimer = null;
$('#search').value = view.q;
$('#stageFilter').value = view.stage;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => update({ q: e.target.value.trim(), page: 1 }), 250);
});
$('#stageFilter').addEventListener('change', (e) => update({ stage: e.target.value, page: 1 }));
$('#resultFilter').addEventListener('click', (e) => {
  const b = e.target.closest('[data-result]');
  if (b) update({ result: b.dataset.result, page: 1 });
});
$('#prevPage').addEventListener('click', () => update({ page: view.page - 1 }));
$('#nextPage').addEventListener('click', () => update({ page: view.page + 1 }));

// ---------- Create a candidate link ----------
let creating = false;
$('#createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (creating) return; // a double-click must not create two candidates
  const submit = e.target.querySelector('button[type=submit]');
  const form = Object.fromEntries(new FormData(e.target));
  if (form.interviewAt) form.interviewAt = new Date(form.interviewAt).toISOString();
  $('#formError').hidden = true;
  creating = true;
  submit.disabled = true;
  submit.textContent = 'Creating link…';
  try {
    const r = await api('/api/verifications', { method: 'POST', body: form });
    $('#created').hidden = false;
    $('#created').innerHTML = `
      <div class="notice">
        <p><b>Link created for ${esc(form.candidateName)}.</b> Send it to the candidate, or attach the calendar invite to the interview. The commit-history check has already started.</p>
        <div class="created-row">
          <div class="copy"><input readonly value="${esc(r.candidateUrl)}" aria-label="Candidate link"><button class="btn sm" id="copyNew">Copy</button></div>
          <a class="btn sm primary" href="/r/${esc(r.id)}">Open report</a><a class="btn sm" href="${esc(r.inviteUrl)}">Download calendar invite</a>
        </div>
      </div>`;
    copyButton($('#copyNew'), r.candidateUrl);
    e.target.reset();
    $('#createForm details').open = false;
    clearFilters(); // show the new candidate at the top of the list
  } catch (err) {
    $('#formError').textContent = err.message;
    $('#formError').hidden = false;
  } finally {
    creating = false;
    submit.disabled = false;
    submit.textContent = 'Create candidate link';
  }
});

health();
refresh();
setInterval(refresh, 5000);
