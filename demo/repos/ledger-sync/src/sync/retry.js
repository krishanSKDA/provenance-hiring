// Retries idempotent ledger API calls. 429 and 5xx are retried with exponential
// backoff and full jitter; everything else fails fast so bad input surfaces early.
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export async function withRetry(fn, { attempts = 5, baseMs = 250, maxMs = 8000, sleep = defaultSleep } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (!isRetryable(err) || attempt === attempts - 1) break;
      await sleep(backoffDelay(attempt, baseMs, maxMs, err));
    }
  }
  throw lastError;
}

export function isRetryable(err) {
  return RETRYABLE.has(err?.status) || err?.code === 'ECONNRESET';
}

// Retry-After wins when the server sends it; otherwise full jitter, so a fleet
// of sync jobs that failed together does not retry together.
export function backoffDelay(attempt, baseMs, maxMs, err) {
  const retryAfter = Number(err?.headers?.['retry-after']);
  if (retryAfter > 0) return Math.min(retryAfter * 1000, maxMs);
  const cap = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.floor(Math.random() * cap);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
