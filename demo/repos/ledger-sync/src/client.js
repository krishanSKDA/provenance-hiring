// Thin fetch wrapper for the ledger API. Errors carry status and headers so
// retry.js can decide what is worth retrying.
export function createClient(baseUrl, token) {
  if (!baseUrl) throw new Error('LEDGER_API_URL is not set');

  async function post(path, body) {
    const res = await fetch(new URL(path, baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.status === 204 ? null : res.json();
    const err = new Error(`Ledger API ${res.status} on ${path}`);
    err.status = res.status;
    err.headers = Object.fromEntries(res.headers);
    throw err;
  }

  return { post };
}
