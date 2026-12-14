// Minimal OFX 1.x reader. OFX 1 is SGML, not XML: closing tags are optional,
// so a real XML parser rejects most bank exports. We read STMTTRN blocks only.
const BLOCK = /<STMTTRN>([\s\S]*?)(?=<STMTTRN>|<\/BANKTRANLIST>|$)/g;

export function parseOfx(text) {
  const lines = [];
  for (const [, block] of text.matchAll(BLOCK)) {
    const line = readTransaction(block);
    if (line && line.amount !== 0) lines.push(line);
  }
  return lines;
}

function readTransaction(block) {
  const amount = Number(readTag(block, 'TRNAMT'));
  const posted = readTag(block, 'DTPOSTED');
  if (!posted || Number.isNaN(amount)) return null;
  return {
    id: readTag(block, 'FITID'),
    date: parseOfxDate(posted),
    description: readTag(block, 'NAME') || readTag(block, 'MEMO') || '',
    amount,
  };
}

export function readTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`));
  return m ? m[1].trim() : '';
}

// 20260314120000.000[-5:EST] -> Date. The bracketed zone is optional and often
// wrong, so we keep the calendar date and ignore the time of day.
export function parseOfxDate(raw) {
  const y = Number(raw.slice(0, 4));
  const m = Number(raw.slice(4, 6));
  const d = Number(raw.slice(6, 8));
  if (m < 1 || m > 12 || d < 1) return null;
  return new Date(Date.UTC(y, m - 1, d));
}
