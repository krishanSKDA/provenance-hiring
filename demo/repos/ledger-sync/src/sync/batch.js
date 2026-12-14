// Splits uploads into batches the ledger API accepts: at most MAX_ITEMS lines
// and MAX_BYTES of JSON per request, whichever limit is hit first.
const MAX_ITEMS = 500;
const MAX_BYTES = 900_000; // the documented limit is 1 MB; keep headroom for the envelope

export function chunkTransactions(lines, { maxItems = MAX_ITEMS, maxBytes = MAX_BYTES } = {}) {
  const batches = [];
  let current = [];
  let size = 2; // the surrounding []

  for (const line of lines) {
    const bytes = byteLength(line);
    if (bytes > maxBytes) throw new Error(`Transaction ${line.bankId} is larger than one batch`);
    const full = current.length >= maxItems || size + bytes + 1 > maxBytes;
    if (full && current.length > 0) {
      batches.push(current);
      current = [];
      size = 2;
    }
    current.push(line);
    size += bytes + 1;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export async function uploadAll(client, lines, onProgress = () => {}) {
  const batches = chunkTransactions(lines);
  let done = 0;
  for (const batch of batches) {
    await client.post('/matches/bulk', batch);
    done += batch.length;
    onProgress(done, lines.length);
  }
  return { batches: batches.length, sent: done };
}
