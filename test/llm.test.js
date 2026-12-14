// The OpenAI wrapper, tested against a fake API: request shape, JSON-mode fallback, validation.
process.env.OPENAI_API_KEY = 'test-key';
delete process.env.DISABLE_LLM;

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

const calls = [];
let replies = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization });
  const r = replies.shift();
  return { ok: r.status === 200, status: r.status, json: async () => r.body };
};
const answer = (content) => ({ status: 200, body: { choices: [{ message: { content: JSON.stringify(content) } }] } });

const { structured, llmStatus, MODEL } = await import('../src/llm.js');
const Schema = z.object({ fix_correct: z.boolean(), explanation_score: z.number().int(), red_flags: z.array(z.string()) });

test('sends a strict JSON schema to the cheapest model and returns the validated answer', async () => {
  replies = [answer({ fix_correct: true, explanation_score: 4, red_flags: [] })];
  const out = await structured(Schema, { system: 'grade', prompt: 'code' });
  assert.deepEqual(out, { fix_correct: true, explanation_score: 4, red_flags: [] });
  const req = calls.at(-1);
  assert.match(req.url, /\/v1\/chat\/completions$/);
  assert.equal(req.auth, 'Bearer test-key');
  assert.equal(req.body.model, MODEL);
  assert.equal(MODEL, 'gpt-6-luna');
  const rf = req.body.response_format;
  assert.equal(rf.type, 'json_schema');
  assert.equal(rf.json_schema.strict, true);
  assert.equal(rf.json_schema.schema.additionalProperties, false);
  assert.ok(!('$schema' in rf.json_schema.schema));
  assert.ok(!('minimum' in rf.json_schema.schema.properties.explanation_score));
  assert.equal(llmStatus().state, 'ok');
});

test('an answer that breaks the schema is rejected, so callers fall back', async () => {
  replies = [answer({ fix_correct: 'yes', explanation_score: 4, red_flags: [] })];
  assert.equal(await structured(Schema, { system: 's', prompt: 'p' }), null);
  assert.match(llmStatus().lastError, /did not match the schema/);
});

test('a model without Structured Outputs falls back to JSON mode and stays there', async () => {
  replies = [
    { status: 400, body: { error: { message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model." } } },
    answer({ fix_correct: false, explanation_score: 1, red_flags: ['generic'] }),
    answer({ fix_correct: true, explanation_score: 5, red_flags: [] }),
  ];
  assert.equal((await structured(Schema, { system: 's', prompt: 'p' })).red_flags[0], 'generic');
  assert.equal(calls.at(-1).body.response_format.type, 'json_object');
  assert.match(calls.at(-1).body.messages[0].content, /matching this JSON schema/);
  const before = calls.length;
  await structured(Schema, { system: 's', prompt: 'p' });
  assert.equal(calls.length, before + 1, 'later calls go straight to JSON mode');
});

test('a bad key turns the model off and returns null', async () => {
  replies = [{ status: 401, body: { error: { message: 'Incorrect API key provided' } } }];
  assert.equal(await structured(Schema, { system: 's', prompt: 'p' }), null);
  assert.equal(llmStatus().state, 'disabled');
});
