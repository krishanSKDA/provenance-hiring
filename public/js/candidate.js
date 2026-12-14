import { $, esc, api, copyButton } from './common.js';

const id = location.pathname.split('/').pop();
let state = null;
let task = null;
let deadline = 0;
let timerHandle = null;
let submitting = false;
let rc = null; // current recall question: { q, deadline, limitMs, blurred, busy, timer }

// ---------- Privacy-preserving telemetry: aggregate counters only, nothing per keystroke is kept ----------
const T = {
  keystrokes: 0, pasteCount: 0, codePasteChars: 0, largestPaste: 0, explanationPasteChars: 0,
  untypedInsertChars: 0, blurCount: 0, hiddenMs: 0, firstKeyMs: null,
  ikiSamples: 0, ikiMean: 0, ikiM2: 0, // Welford running variance of inter-key intervals
};
let tStart = 0;
let lastKeyAt = 0;
let awaySince = null;
const lastSeen = { code: '', explanation: '' };

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.length !== 1 && !['Backspace', 'Delete', 'Enter', 'Tab'].includes(e.key)) return;
  const now = performance.now();
  T.keystrokes++;
  if (T.firstKeyMs === null) T.firstKeyMs = Math.round(now - tStart);
  const gap = now - lastKeyAt;
  if (lastKeyAt && gap < 2000) {
    T.ikiSamples++;
    const d = gap - T.ikiMean;
    T.ikiMean += d / T.ikiSamples;
    T.ikiM2 += d * (gap - T.ikiMean);
  }
  lastKeyAt = now;
}

function onPaste(field) {
  return (e) => {
    const n = (e.clipboardData ?? e.dataTransfer)?.getData('text')?.length ?? 0;
    T.pasteCount++;
    if (field === 'code') {
      T.codePasteChars += n;
      T.largestPaste = Math.max(T.largestPaste, n);
    } else {
      T.explanationPasteChars += n;
    }
  };
}

function onInput(field) {
  return (e) => {
    const typed = performance.now() - lastKeyAt < 150;
    const kind = e.inputType ?? '';
    if (kind.startsWith('insert') && kind !== 'insertFromPaste' && kind !== 'insertFromDrop' && !typed) {
      T.untypedInsertChars += e.data?.length ?? 0;
    }
    lastSeen[field] = e.target.value;
    if (field === 'code') renderGutter();
  };
}

function watchFocus() {
  window.addEventListener('blur', () => {
    if (rc?.q && !rc.busy) rc.blurred = true;
    if (!task || submitting) return;
    T.blurCount++;
    awaySince = performance.now();
  });
  window.addEventListener('focus', () => {
    if (awaySince !== null) T.hiddenMs += performance.now() - awaySince;
    awaySince = null;
  });
}

function telemetrySnapshot() {
  // Changes that never produced an input event (e.g. a script setting .value) count as untyped.
  for (const field of ['code', 'explanation']) {
    const now = $(`#${field}`).value;
    if (now !== lastSeen[field]) T.untypedInsertChars += Math.max(1, Math.abs(now.length - lastSeen[field].length));
  }
  if (awaySince !== null) T.hiddenMs += performance.now() - awaySince;
  return {
    keystrokes: T.keystrokes, pasteCount: T.pasteCount, codePasteChars: T.codePasteChars, largestPaste: T.largestPaste,
    explanationPasteChars: T.explanationPasteChars, untypedInsertChars: T.untypedInsertChars,
    blurCount: T.blurCount, hiddenMs: Math.round(T.hiddenMs), firstKeyMs: T.firstKeyMs,
    ikiSamples: T.ikiSamples, ikiMean: Math.round(T.ikiMean), ikiStd: Math.round(Math.sqrt(T.ikiSamples > 1 ? T.ikiM2 / (T.ikiSamples - 1) : 0)),
  };
}

// ---------- UI ----------
function show(step) {
  const order = ['identity', 'brief', 'recall', 'task', 'done'];
  for (const s of order) $(`#step-${s}`).hidden = s !== step;
  document.querySelectorAll('.steps li').forEach((li) => {
    const i = order.indexOf(li.dataset.step);
    li.className = i < order.indexOf(step) ? 'done' : i === order.indexOf(step) ? 'active' : '';
  });
}

function renderGutter() {
  const lines = $('#code').value.split('\n').length;
  $('#gutter').textContent = Array.from({ length: lines }, (_, i) => task.startLine + i).join('\n');
}

function msg(el, text, tone) {
  el.hidden = !text;
  el.textContent = text ?? '';
  el.style.color = tone === 'bad' ? 'var(--risk)' : tone === 'good' ? 'var(--verified)' : 'var(--graphite)';
}

function startTask(data) {
  task = data.task;
  const skew = Date.now() - new Date(data.serverNow);
  deadline = new Date(data.startedAt).getTime() + task.timeLimitSec * 1000 + skew;
  tStart = performance.now();

  $('#taskRepo').textContent = task.repo;
  $('#fileBar').textContent = `${task.path}, lines ${task.startLine} to ${task.startLine + task.code.split('\n').length - 1}${task.functionName ? `, in ${task.functionName}` : ''}`;
  $('#taskHint').innerHTML = `<b>Bug report:</b> ${esc(task.hint)}`;
  $('#questionLabel').textContent = task.question;
  const code = $('#code');
  code.value = task.code;
  lastSeen.code = task.code;
  renderGutter();
  show('task');
  // Start at the top of the snippet: a plain focus() puts the caret, and the scroll, at the end.
  code.setSelectionRange(0, 0);
  code.scrollTop = 0;
  $('#gutter').scrollTop = 0;
  code.focus({ preventScroll: true });
  $('#step-task').scrollIntoView({ block: 'start' });

  timerHandle = setInterval(tick, 250);
  tick();
}

function tick() {
  const left = Math.max(0, deadline - Date.now());
  const m = Math.floor(left / 60000);
  const s = Math.floor((left % 60000) / 1000);
  $('#timer').textContent = `${m}:${String(s).padStart(2, '0')}`;
  $('#timer').classList.toggle('low', left < 60000);
  if (left === 0 && !submitting) submit(true);
}

async function submit(auto = false) {
  if (submitting) return;
  submitting = true;
  clearInterval(timerHandle);
  $('#submitBtn').disabled = true;
  msg($('#submitMsg'), auto ? "Time is up. Submitting your fix…" : 'Submitting your fix…');
  try {
    await api(`/api/verifications/${id}/submit`, {
      method: 'POST',
      body: { code: $('#code').value, explanation: $('#explanation').value, telemetry: telemetrySnapshot() },
    });
    show('done');
  } catch (err) {
    submitting = false;
    $('#submitBtn').disabled = false;
    msg($('#submitMsg'), err.message, 'bad');
  }
}

// ---------- Wiring ----------
const code = $('#code');
const explanation = $('#explanation');
code.addEventListener('keydown', onKey);
explanation.addEventListener('keydown', onKey);
code.addEventListener('paste', onPaste('code'));
code.addEventListener('drop', onPaste('code'));
explanation.addEventListener('paste', onPaste('explanation'));
explanation.addEventListener('drop', onPaste('explanation'));
code.addEventListener('input', onInput('code'));
explanation.addEventListener('input', onInput('explanation'));
code.addEventListener('scroll', () => ($('#gutter').scrollTop = code.scrollTop));
code.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  e.preventDefault();
  document.execCommand('insertText', false, '    ');
});
watchFocus();

$('#resetBtn').addEventListener('click', () => {
  code.value = task.code;
  lastSeen.code = task.code;
  renderGutter();
});
$('#submitBtn').addEventListener('click', () => submit(false));

$('#verifyBtn').addEventListener('click', async () => {
  $('#verifyBtn').disabled = true;
  msg($('#identityMsg'), 'Checking your GitHub account…');
  try {
    const r = await api(`/api/verifications/${id}/ownership`, { method: 'POST', body: {} });
    if (r.proven) {
      msg($('#identityMsg'), `Confirmed through your ${r.method}.`, 'good');
      setTimeout(() => show('brief'), 600);
    } else {
      msg($('#identityMsg'), r.message, 'bad');
    }
  } catch (err) {
    msg($('#identityMsg'), err.message, 'bad');
  } finally {
    $('#verifyBtn').disabled = false;
  }
});

$('#skipBtn').addEventListener('click', async () => {
  await api(`/api/verifications/${id}/ownership`, { method: 'POST', body: { skip: true } });
  show('brief');
});

// ---------- Rapid recall: the server serves and times one question at a time ----------
const fmtCode = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

function recallLoading(text) {
  $('#rcBody').hidden = true;
  $('#rcLoading').hidden = false;
  $('#rcLoadingText').textContent = text;
}

async function nextRecall() {
  try {
    const r = await api(`/api/verifications/${id}/recall/next`, { method: 'POST', body: {} });
    if (r.done) return beginTask();
    showQuestion(r);
  } catch (err) {
    rc = null;
    show('brief');
    $('#startBtn').disabled = false;
    $('#startMsg').textContent = err.message;
  }
}

function showQuestion(r) {
  const q = r.question;
  rc = { q, limitMs: r.timeLimitSec * 1000, deadline: Date.now() + r.remainingMs, blurred: false, busy: false };
  $('#rcIndex').textContent = r.index + 1;
  $('#rcTotal').textContent = r.total;
  $('#rcPrompt').innerHTML = fmtCode(q.prompt);
  $('#rcOptions').innerHTML = q.options
    .map((o, i) => `<button class="btn rc-option ${q.mono ? 'mono' : ''}" data-choice="${i}"><kbd>${i + 1}</kbd>${esc(o)}</button>`)
    .join('');
  $('#rcLoading').hidden = true;
  $('#rcBody').hidden = false;
  rc.timer = setInterval(recallTick, 100);
  recallTick();
}

function recallTick() {
  if (!rc || rc.busy) return;
  const left = Math.max(0, rc.deadline - Date.now());
  $('#rcTimer').textContent = `0:${String(Math.ceil(left / 1000)).padStart(2, '0')}`;
  $('#rcTimer').classList.toggle('low', left < 6000);
  $('#rcBar').style.width = `${(left / rc.limitMs) * 100}%`;
  $('#rcBar').classList.toggle('low', left < 6000);
  if (left === 0) answerRecall(-1, true);
}

async function answerRecall(choice, timeout = false) {
  if (!rc || rc.busy) return;
  rc.busy = true;
  clearInterval(rc.timer);
  document.querySelectorAll('#rcOptions button, #rcDontKnow').forEach((b) => (b.disabled = true));
  const { q, blurred } = rc;
  try {
    await api(`/api/verifications/${id}/recall/answer`, { method: 'POST', body: { qid: q.id, choice, timeout, blurred } });
  } catch (err) {
    msg($('#rcMsg'), err.message, 'bad');
  }
  document.querySelectorAll('#rcDontKnow').forEach((b) => (b.disabled = false));
  rc = null;
  recallLoading('Loading…');
  nextRecall();
}

async function beginTask() {
  recallLoading('Recall round complete. Preparing your live task…');
  try {
    startTask(await api(`/api/verifications/${id}/start`, { method: 'POST', body: {} }));
  } catch (err) {
    show('brief');
    $('#startBtn').disabled = false;
    $('#startMsg').textContent = err.message;
  }
}

$('#rcOptions').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-choice]');
  if (b) answerRecall(Number(b.dataset.choice));
});
$('#rcDontKnow').addEventListener('click', () => answerRecall(-1));
document.addEventListener('keydown', (e) => {
  if (!rc || rc.busy || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '0') answerRecall(-1);
  const n = Number(e.key);
  if (n >= 1 && n <= rc.q.options.length) answerRecall(n - 1);
});

$('#startBtn').addEventListener('click', () => {
  $('#startBtn').disabled = true;
  $('#startMsg').textContent = '';
  show('recall');
  recallLoading('Building questions from your repositories (up to about 30 seconds)…');
  nextRecall();
});

async function init() {
  try {
    state = await api(`/api/verifications/${id}/candidate`);
  } catch (err) {
    $('#loading').hidden = true;
    $('#fatal').hidden = false;
    $('#fatal').textContent = err.message;
    return;
  }
  $('#loading').hidden = true;
  $('#app').hidden = false;
  $('#hello').textContent = `Hi ${state.name.split(' ')[0]}`;
  $('#loginLabel').textContent = `@${state.githubLogin}`;
  $('#token').textContent = state.token;
  copyButton($('#copyToken'), state.token);
  if (state.demoAccount) {
    $('#demoGist').hidden = false;
    $('#demoGistBtn').addEventListener('click', async () => {
      $('#demoGistBtn').disabled = true;
      try {
        await api(`/api/demo/publish-gist/${id}`, { method: 'POST', body: {} });
        msg($('#identityMsg'), 'Gist published. Now select Check my account.', 'good');
      } catch (err) {
        $('#demoGistBtn').disabled = false;
        msg($('#identityMsg'), err.message, 'bad');
      }
    });
  }

  if (['completed', 'grading'].includes(state.status)) return show('done');
  if (state.task && state.startedAt) return startTask({ task: state.task, startedAt: state.startedAt, serverNow: state.serverNow });
  if (state.identity?.checked) return show('brief');
  show('identity');
}

init();
