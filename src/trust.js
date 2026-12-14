// Trust score: every point comes from a named reason a recruiter can read and challenge.
import { signal } from './signals.js';
import { recallSummary, FAST_MS, SLOW_MS } from './recall.js';

const BASE = 50;

function recallSignals(recall) {
  const out = [];
  if (!recall) return out;
  if (recall.skipped) {
    out.push(signal(0, 'info', 'Rapid recall round not available', recall.reason ?? 'Not enough material in the repository to build questions.'));
    return out;
  }
  if (!recall.completedAt) return out;
  const s = recallSummary(recall);
  const med = s.medianCorrectMs == null ? null : (s.medianCorrectMs / 1000).toFixed(1);
  if (s.correct / s.total >= 0.8 && s.medianCorrectMs <= FAST_MS) {
    out.push(signal(15, 'good', `Recalled ${s.correct} of ${s.total} details of their own repositories instantly`, `Median answer time ${med}s. Answering from memory this fast is hard without being the author.`));
  } else if (s.correct / s.total >= 0.6) {
    out.push(signal(7, 'good', `Recalled ${s.correct} of ${s.total} details of their own repositories`, med ? `Median correct answer time ${med}s.` : ''));
  }
  if (s.wrong >= 2) {
    out.push(signal(-12, 'bad', `Chose wrong answers about their own repositories (${s.wrong} of ${s.total})`, 'Every question offered "I don’t remember". Picking a wrong answer instead suggests guessing.'));
  }
  if (s.dontKnow + s.timedOut >= Math.ceil(s.total / 2)) {
    out.push(signal(-6, 'warn', `Could not recall ${s.dontKnow + s.timedOut} of ${s.total} details`, `${s.dontKnow} "I don’t remember", ${s.timedOut} ran out of time.`));
  }
  if (s.slowCorrect >= 2) {
    out.push(signal(-6, 'warn', `${s.slowCorrect} correct answers took over ${SLOW_MS / 1000}s`, 'Slow correct answers are consistent with searching the repository during the question.'));
  }
  if (s.blurred >= 1) {
    out.push(signal(-8, 'warn', `Left the window during ${s.blurred} recall question(s)`, 'Switching away mid-question is the main way to look an answer up.'));
  }
  return out;
}

function sessionSignals(t, durationMs) {
  const out = [];
  if (!t) return out;
  if (t.largestPaste >= 80 || t.codePasteChars >= 150) {
    out.push(signal(-15, 'bad', `Pasted ${t.codePasteChars} characters into the code editor`, `Largest single paste: ${t.largestPaste} characters. The author of the code would not need to paste a fix.`));
  } else if (t.pasteCount > 0) {
    out.push(signal(0, 'info', `${t.pasteCount} small paste(s)`, `${t.codePasteChars} characters in total. Normal editing behavior.`));
  }
  if (t.explanationPasteChars >= 60) {
    out.push(signal(-10, 'warn', 'The written explanation was pasted, not typed', `${t.explanationPasteChars} characters were pasted into the answer box.`));
  }
  const hiddenSec = Math.round(t.hiddenMs / 1000);
  if (t.blurCount >= 3 || t.hiddenMs >= 30000) {
    out.push(signal(-8, 'warn', `Left the task window ${t.blurCount} times (${hiddenSec}s away)`, 'This can mean looking things up or being coached off-screen.'));
  } else if (t.blurCount === 0) {
    out.push(signal(3, 'good', 'Stayed in the task window for the whole session', 'No focus changes were detected.'));
  } else {
    out.push(signal(0, 'info', `Left the task window ${t.blurCount} time(s) (${hiddenSec}s away)`, 'This is within normal limits.'));
  }
  if (t.untypedInsertChars >= 80) {
    out.push(signal(-12, 'bad', `${t.untypedInsertChars} characters appeared without keystrokes`, 'Text was inserted programmatically or by an automation tool, not typed.'));
  }
  if (t.ikiSamples >= 40 && t.ikiMean > 0 && t.ikiStd / t.ikiMean < 0.25) {
    out.push(signal(-10, 'warn', 'Typing rhythm is unnaturally uniform', `Variation between keystrokes is ${(t.ikiStd / t.ikiMean).toFixed(2)}. Human typing is usually above 0.5. This suggests scripted input.`));
  }
  if (durationMs && t.firstKeyMs != null && t.firstKeyMs > durationMs * 0.8 && durationMs > 120000) {
    out.push(signal(-4, 'warn', 'Long idle start, then a burst of edits', `The first keystroke came ${Math.round(t.firstKeyMs / 1000)}s after the task started.`));
  }
  return out;
}

function liveSignals(v) {
  const g = v.grading;
  const out = [];
  if (!g) return out;
  const mins = (v.submission.durationMs / 60000).toFixed(1);
  if (g.fixCorrect) {
    const fast = v.submission.durationMs < v.task.timeLimitSec * 1000 * 0.4;
    out.push(signal(fast ? 30 : 25, 'good', `Fixed the injected bug in their own code in ${mins} min`, `Checked by ${g.fixMethod}.${g.fixReasoning ? ' ' + g.fixReasoning : ''}`));
  } else if (g.outcome === 'unchanged') {
    out.push(signal(-20, 'bad', 'Submitted their own code without changing it', 'The injected bug was not found.'));
  } else {
    out.push(signal(-15, 'bad', 'Did not fix the injected bug in their own code', `Checked by ${g.fixMethod}.${g.fixReasoning ? ' ' + g.fixReasoning : ''}`));
  }
  if (v.submission.durationMs > v.task.timeLimitSec * 1000 + 30000) {
    out.push(signal(-5, 'warn', 'Exceeded the time limit', `Took ${mins} min of the ${v.task.timeLimitSec / 60} min allowed.`));
  }
  const s = g.explanationScore;
  const detail = `Scored ${s}/5 by ${g.explanationMethod}.${g.explanationFeedback ? ' ' + g.explanationFeedback : ''}`;
  if (s >= 4) out.push(signal(10, 'good', 'Explained the design with author-level detail', detail));
  else if (s >= 2) out.push(signal(0, 'info', 'The design explanation was generic', detail));
  else out.push(signal(-10, 'bad', 'Could not explain the design of their own code', detail));
  for (const flag of g.redFlags ?? []) out.push(signal(-3, 'warn', 'Reviewer flag', flag));
  return out;
}

export function computeTrust(v) {
  const identity = [];
  if (v.identity?.proven) {
    identity.push(signal(15, 'good', `Controls the GitHub account @${v.candidate.githubLogin}`, `The one-time token was found in the account's ${v.identity.method}.`));
  } else if (v.identity?.checked) {
    identity.push(signal(-25, 'bad', 'Control of the GitHub account was not proven', 'The candidate skipped the token challenge. Anyone can claim a public profile.'));
  }

  const sections = [
    { id: 'identity', title: 'Account ownership', done: Boolean(v.identity?.checked), reasons: identity },
    { id: 'history', title: 'History integrity', done: Boolean(v.history && !v.history.error), error: v.history?.error ?? null, reasons: v.history?.signals ?? [] },
    // Verifications created before the recall round existed count it as done once the task is graded.
    { id: 'recall', title: 'Rapid recall', done: Boolean(v.recall?.completedAt || v.recall?.skipped || (!v.recall && v.grading)), reasons: recallSignals(v.recall) },
    { id: 'live', title: 'Live authorship task', done: Boolean(v.grading), reasons: liveSignals(v) },
    { id: 'session', title: 'Session integrity', done: Boolean(v.telemetry), reasons: sessionSignals(v.telemetry, v.submission?.durationMs) },
  ];

  const all = sections.flatMap((s) => s.reasons);
  const score = Math.max(0, Math.min(100, Math.round(BASE + all.reduce((sum, r) => sum + r.impact, 0))));
  const complete = sections.every((s) => s.done);
  let band = !complete ? 'Provisional' : score >= 75 ? 'Verified' : score >= 50 ? 'Needs review' : 'High risk';
  // "Verified" is a claim about identity, so it requires proof of account control, whatever the score.
  let cap = null;
  if (band === 'Verified' && !v.identity?.proven) {
    band = 'Needs review';
    cap = 'Capped at Needs review: the score is high, but the candidate did not prove control of the GitHub account. Ask them to complete the token step.';
  }
  const topReasons = [...all].filter((r) => r.impact !== 0).sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact)).slice(0, 5);

  return { score, band, cap, complete, base: BASE, sections, topReasons };
}
