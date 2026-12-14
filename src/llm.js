// OpenAI wrapper for structured JSON output. Returns null on any failure so callers can fall back
// to deterministic logic: the product must keep working without an API key.
// Calls the REST API directly (no SDK) and validates every answer against the zod schema.
import { z } from 'zod';

export const MODEL = process.env.OPENAI_MODEL || 'gpt-6-luna'; // cheapest current text model on OpenAI's pricing page
const API_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions';

const status = { provider: 'OpenAI', state: 'untested', lastError: null, outputMode: 'json_schema' };
const disabled = () => process.env.DISABLE_LLM === '1' || !process.env.OPENAI_API_KEY;

export function llmStatus() {
  if (disabled() && status.state === 'untested') status.state = 'disabled';
  return { model: MODEL, ...status };
}

// "OpenAI gpt-6-luna", for reports that say who graded what.
export const llmLabel = () => `${status.provider} ${MODEL}`;

// zod -> JSON schema that OpenAI's strict mode accepts.
function strictSchema(schema) {
  const clean = (node) => {
    if (Array.isArray(node)) return node.map(clean);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '$schema' || k === 'minimum' || k === 'maximum') continue; // zod adds safe-integer bounds
      out[k] = clean(v);
    }
    return out;
  };
  return clean(z.toJSONSchema(schema));
}

async function call(body) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data, message: data?.error?.message ?? `HTTP ${res.status}` };
}

export async function structured(schema, { system, prompt, maxTokens = 8000 }) {
  if (disabled()) {
    status.state = 'disabled';
    return null;
  }
  const jsonSchema = strictSchema(schema);
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: prompt },
  ];
  try {
    let res;
    if (status.outputMode === 'json_schema') {
      res = await call({
        model: MODEL,
        messages,
        max_completion_tokens: maxTokens,
        response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema: jsonSchema } },
      });
      // A model without Structured Outputs: switch to JSON mode for this and every later call.
      if (!res.ok && res.status === 400 && /response_format|json_schema|structured/i.test(res.message)) {
        status.outputMode = 'json_object';
        console.warn('[llm] model does not support json_schema; using JSON mode with zod validation');
      }
    }
    if (status.outputMode === 'json_object') {
      res = await call({
        model: MODEL,
        max_completion_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: `${system}\n\nReply with one JSON object only, matching this JSON schema exactly:\n${JSON.stringify(jsonSchema)}` },
          messages[1],
        ],
      });
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) status.state = 'disabled';
      status.lastError = `API error ${res.status}: ${res.message}`;
      console.warn('[llm]', status.lastError);
      return null;
    }
    const msg = res.data.choices?.[0]?.message;
    if (msg?.refusal) {
      status.lastError = `refusal: ${msg.refusal}`;
      return null;
    }
    const parsed = schema.safeParse(JSON.parse(msg?.content ?? ''));
    if (!parsed.success) {
      status.lastError = `answer did not match the schema: ${parsed.error.issues[0]?.message ?? 'invalid'}`;
      console.warn('[llm]', status.lastError);
      return null;
    }
    status.state = 'ok';
    status.lastError = null;
    return parsed.data;
  } catch (err) {
    status.state = 'unavailable';
    status.lastError = err?.message ?? String(err);
    console.warn('[llm]', status.lastError);
    return null;
  }
}
