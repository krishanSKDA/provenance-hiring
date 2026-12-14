// Hiring-workflow integrations: calendar invite, embeddable badge, ATS webhook.

const icsEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsDate = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function buildIcs({ id, candidateName, role, interviewAt, candidateUrl, reportUrl }) {
  let start = interviewAt ? new Date(interviewAt) : null;
  if (!start || Number.isNaN(+start)) {
    start = new Date(Date.now() + 86400000);
    start.setUTCHours(15, 0, 0, 0);
  }
  const end = new Date(+start + 45 * 60000);
  const description = [
    `Technical interview with ${candidateName}${role ? ` for ${role}` : ''}.`,
    '',
    `Candidate: complete your 10-minute proof-of-work check before the call: ${candidateUrl}`,
    `Interviewers: trust report: ${reportUrl}`,
    '',
    'Provenance never records camera, microphone or keystroke logs.',
  ].join('\n');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Provenance//Proof of Work//EN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${id}@provenance`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsEscape(`Interview: ${candidateName}${role ? ` (${role})` : ''}`)}`,
    `DESCRIPTION:${icsEscape(description)}`,
    `URL:${candidateUrl}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

// Same verdict inks as the report.
const BAND_COLOR = { Verified: '#1d6b4a', 'Needs review': '#946000', 'High risk': '#a8321f', Provisional: '#586271' };

export function badgeSvg(trust) {
  const left = 'Provenance';
  const right = trust ? (trust.complete ? `${trust.band}, ${trust.score}` : 'in progress') : 'pending';
  const color = BAND_COLOR[trust?.band] ?? BAND_COLOR.Provisional;
  const lw = 7 * left.length + 20;
  const rw = 7 * right.length + 20;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + rw}" height="20" role="img" aria-label="${esc(left)}: ${esc(right)}">
<rect width="${lw}" height="20" rx="3" fill="#1b2433"/><rect x="${lw}" width="${rw}" height="20" rx="3" fill="${color}"/>
<rect x="${lw}" width="4" height="20" fill="${color}"/>
<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">
<text x="${lw / 2}" y="14">${esc(left)}</text><text x="${lw + rw / 2}" y="14">${esc(right)}</text></g></svg>`;
}

export async function notifyAts(v, trust, links) {
  const url = process.env.ATS_WEBHOOK_URL;
  if (!url) return { sent: false };
  const payload = {
    event: 'candidate.verification.completed',
    verification_id: v.id,
    candidate: { name: v.candidate.name, email: v.candidate.email, github: v.candidate.githubLogin },
    trust_score: trust.score,
    band: trust.band,
    reasons: trust.topReasons.map((r) => `${r.impact > 0 ? '+' : ''}${r.impact} ${r.label}`),
    report_url: links.reportUrl,
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    console.warn('[ats] webhook failed:', err.message);
    return { sent: false, error: err.message };
  }
}
