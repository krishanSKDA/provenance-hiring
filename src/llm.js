// Claude wrapper for structured JSON output. Returns null on any failure so callers can fall back
// to deterministic logic: the product must keep working without an API key.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

export const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

let client = null;
const status = { state: process.env.DISABLE_LLM === '1' ? 'disabled' : 'untested', lastError: null };

export function llmStatus() {
  return { model: MODEL, ...status };
}

export async function structured(schema, { system, prompt, effort = 'medium', maxTokens = 16000 }) {
  if (process.env.DISABLE_LLM === '1') status.state = 'disabled';
  if (status.state === 'disabled') return null;
  try {
    client ??= new Anthropic();
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: maxTokens,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort, format: betaZodOutputFormat(schema) },
      system,
      messages: [{ role: 'user', content: prompt }],
    });
    if (res.stop_reason === 'refusal') {
      status.lastError = `refusal (${res.stop_details?.category ?? 'unknown'})`;
      return null;
    }
    status.state = 'ok';
    status.lastError = null;
    return res.parsed_output ?? null;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      status.state = 'disabled';
      status.lastError = 'authentication failed; using deterministic fallback';
    } else if (err instanceof Anthropic.RateLimitError) {
      status.lastError = 'rate limited';
    } else if (err instanceof Anthropic.APIError) {
      status.lastError = `API error ${err.status}: ${err.message}`;
    } else {
      status.state = 'unavailable';
      status.lastError = err?.message ?? String(err);
    }
    console.warn('[llm]', status.lastError);
    return null;
  }
}
