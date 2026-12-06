import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIImageProvider, OpenAIProviderError, normalizeResponse, parseBatchOutputs } from '../lib/images/provider.mjs';

const b64 = 'aGVsbG8=';
const bytes = new TextEncoder().encode('hello');
const task = { model: 'gpt-image-2.6-flare', prompt: 'A blue teapot', size: '1024x1024', quality: 'medium', output_format: 'png', background: 'opaque' };
const fileAsset = { provider_file_id: 'file-ref1', mime: 'image/png', name: 'ref.png' };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const image = (format = 'png') => ({ data: [{ b64_json: b64 }], output_format: format, usage: { input_tokens: 5, output_tokens: 7, input_tokens_details: { text_tokens: 3, image_tokens: 2 } } });

function mock(responder) {
  const calls = [];
  const provider = new OpenAIImageProvider('sk-test-do-not-leak', { fetchImpl: async (url, options) => {
    const call = { url, ...options };
    calls.push(call);
    return responder(call, calls.length);
  } });
  return { provider, calls };
}

test('credential transport only uses the fixed official origin and refuses redirects', async () => {
  assert.throws(() => new OpenAIImageProvider('secret', { origin: 'https://attacker.example/v1' }), e => e.code === 'invalid_provider_origin');
  const { provider, calls } = mock(() => json({ data: [{ id: 'gpt-image-2.6-flare' }, { id: 'gpt-5.4-mini' }, { id: 'chatgpt-image-latest' }] }));
  assert.deepEqual(await provider.listModels(), ['chatgpt-image-latest', 'gpt-image-2.6-flare']);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer sk-test-do-not-leak');
  assert.equal(calls[0].redirect, 'manual');
  assert.equal(JSON.stringify(provider).includes('sk-test'), false);
});

test('manual redirects fail without a second request or exposing the target', async () => {
  const {provider, calls} = mock(() => new Response('', {status: 302, headers: {Location: 'https://redirect.invalid/collect'}}));
  await assert.rejects(provider.listModels(), error => error.status === 302 && !JSON.stringify(error).includes('redirect.invalid'));
  assert.equal(calls.length, 1);assert.equal(calls[0].redirect, 'manual');
});

test('background requests preserve explicit model, image references, mask and tuning', async () => {
  const { provider, calls } = mock(() => json({ id: 'resp_one', status: 'queued' }));
  const result = await provider.submitBackground({ ...task, complexity: 'high', moderation: 'auto' }, { references: [fileAsset], mask: { ...fileAsset, provider_file_id: 'file-mask1' } }, { requestId: 'task-123' });
  assert.equal(result.id, 'resp_one');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, 'gpt-5.4-mini');
  assert.equal(body.background, true);
  assert.equal(body.store, true);
  assert.equal(body.max_tool_calls, 1);
  assert.deepEqual(body.tool_choice, { type: 'image_generation' });
  assert.equal(body.tools[0].model, task.model);
  assert.equal(body.tools[0].action, 'edit');
  assert.equal(body.tools[0].complexity, 'high');
  assert.deepEqual(body.tools[0].input_image_mask, { file_id: 'file-mask1' });
  assert.deepEqual(body.input[0].content[1], { type: 'input_image', file_id: 'file-ref1' });
  assert.equal('n' in body.tools[0], false);
  assert.equal('prompt' in body.tools[0], false);
  assert.equal(calls[0].headers.get('X-Client-Request-Id'), 'task-123');
  assert.equal(calls[0].headers.get('Idempotency-Key'), 'task-123');
});

test('background GIF and SVG options pass through without declaring unsupported markup or partial previews', async () => {
  const { provider, calls } = mock(() => json({ id: 'resp_one', status: 'queued' }));
  await provider.submitBackground({ ...task, output_format: 'gif', frame_count: 8, frame_duration_ms: 150 }, {});
  assert.equal(JSON.parse(calls[0].body).tools[0].frame_count, 8);
  await provider.submitBackground({ ...task, output_format: 'svg', svg: { model: 'gpt-5.4-mini', reasoning: { effort: 'low' } } });
  assert.deepEqual(JSON.parse(calls[1].body).tools[0].svg, { model: 'gpt-5.4-mini', reasoning: { effort: 'low' } });
  await assert.rejects(provider.submitBackground(task, { references: [fileAsset], markup: fileAsset }), e => e.code === 'markup_requires_images_api');
  await assert.rejects(provider.submitBackground({ ...task, partial_images: 1 }), e => e.code === 'partial_requires_direct');
  assert.equal(calls.length, 2);
});

test('response normalization keeps image usage separate from main-model usage', () => {
  const mainUsage = { input_tokens: 45, output_tokens: 35 };
  const imageUsage = { input_tokens: 5, output_tokens: 9, input_tokens_details: { text_tokens: 3, image_tokens: 2 } };
  const normalized = normalizeResponse({ status: 'completed', usage: mainUsage, output: [{ type: 'image_generation_call', status: 'completed', result: b64, output_format: 'webp', revised_prompt: 'A refined teapot prompt', usage: imageUsage }] });
  assert.equal(normalized.state, 'completed');
  assert.deepEqual(normalized.outputs, [{ bytes, mime: 'image/webp' }]);
  assert.deepEqual(normalized.usage, { image: imageUsage, main: mainUsage });
  assert.deepEqual(normalized.revised_prompts, ['A refined teapot prompt']);
  assert.deepEqual(normalizeResponse({ status: 'in_progress', usage: mainUsage }).usage, { image: null, main: mainUsage });
  assert.equal(normalizeResponse({ status: 'completed', output: [] }).error.code, 'missing_image_output');
  assert.equal(normalizeResponse({ status: 'completed', output: [{ type: 'image_generation_call', status: 'failed', error: { code: 'moderation_blocked', message: 'private detail' } }] }).error.code, 'moderation_blocked');
});

test('direct reference editing uses JSON file IDs and exact markup reference', async () => {
  const { provider, calls } = mock(() => json(image()));
  const result = await provider.generateDirect({ ...task, complexity: 'low' }, { references: [fileAsset], markup: { ...fileAsset, provider_file_id: 'file-markup1' } });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/images/edits');
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.images, [{ file_id: 'file-ref1' }]);
  assert.deepEqual(body.markup, { file_id: 'file-markup1' });
  assert.equal(body.n, 1);
  assert.equal(body.complexity, 'low');
  assert.deepEqual(result.outputs[0].bytes, bytes);
  assert.equal(result.usage.output_tokens, 7);
});

test('byte-only direct edits use multipart while masks and markup remain exclusive', async () => {
  const { provider, calls } = mock(() => json(image()));
  const asset = { bytes, mime: 'image/png', name: 'ref.png' };
  await provider.generateDirect(task, { references: [asset], mask: asset });
  assert.ok(calls[0].body instanceof FormData);
  assert.equal(calls[0].headers.has('Content-Type'), false);
  assert.equal(calls[0].body.getAll('image[]').length, 1);
  assert.ok(calls[0].body.get('mask') instanceof Blob);
  await assert.rejects(provider.generateDirect(task, { references: [asset], mask: asset, markup: asset }), e => e.code === 'mask_markup_conflict');
  assert.equal(calls.length, 1);
});

test('SSE handles split frames, sends partial previews, and keeps the completed usage', async () => {
  const partial = `event: image_generation.partial_image\r\ndata: ${JSON.stringify({ type: 'image_generation.partial_image', b64_json: b64, partial_image_index: 0 })}\r\n\r\n`;
  const final = `data: ${JSON.stringify({ type: 'image_generation.completed', b64_json: b64, output_format: 'png', usage: { output_tokens: 11 } })}\n\ndata: [DONE]\n\n`;
  const chunks = [partial.slice(0, 32), partial.slice(32, -2), partial.slice(-2) + final];
  const { provider, calls } = mock(() => new Response(new ReadableStream({ start(controller) { for (const part of chunks) controller.enqueue(new TextEncoder().encode(part)); controller.close(); } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const previews = [];
  const result = await provider.generateDirect({ ...task, partial_images: 1 }, {}, { onPartial: async value => previews.push(value) });
  assert.equal(JSON.parse(calls[0].body).stream, true);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].index, 0);
  assert.deepEqual(result.outputs[0].bytes, bytes);
  assert.equal(result.usage.output_tokens, 11);
});

test('provider errors do not expose upstream bodies or credentials and do not retry POST', async () => {
  const { provider, calls } = mock(() => json({ error: { code: 'rate_limit_exceeded', message: 'credential sk-test-do-not-leak and private prompt' } }, 429, { 'Retry-After': '12' }));
  await assert.rejects(provider.submitBackground(task), error => {
    assert.ok(error instanceof OpenAIProviderError);
    assert.equal(error.code, 'rate_limit_exceeded');
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, 12);
    assert.equal(error.uncertain, false);
    assert.equal(JSON.stringify(error).includes('sk-test'), false);
    assert.equal(error.message.includes('private'), false);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('lost POST responses are marked uncertain and never replayed automatically', async () => {
  const { provider, calls } = mock(() => { throw new Error('socket closed with secret'); });
  await assert.rejects(provider.submitBackground(task), e => e.code === 'provider_connection_error' && e.uncertain);
  assert.equal(calls.length, 1);
  const broken = mock(() => new Response('{broken JSON'));
  await assert.rejects(broken.provider.submitBackground(task), e => e.code === 'invalid_provider_response' && e.uncertain);
});

test('invalid provider IDs and output URLs cannot make off-origin requests', async () => {
  const { provider, calls } = mock(() => json({ data: [{ url: 'https://attacker.example/image.png' }] }));
  await assert.rejects(provider.getResponse('../secret'), e => e.code === 'invalid_provider_id');
  await assert.rejects(provider.getFileContent('https://attacker.example/'), e => e.code === 'invalid_provider_id');
  await assert.rejects(provider.generateDirect(task), e => e.code === 'missing_image_output');
  assert.equal(calls.length, 1);
});

test('upload sends the documented vision purpose and returns only the provider file ID', async () => {
  const { provider, calls } = mock(() => json({ id: 'file-photo1' }));
  assert.equal(await provider.upload(bytes, 'image/png', 'reference.png'), 'file-photo1');
  assert.equal(calls[0].body.get('purpose'), 'vision');
  assert.equal(calls[0].body.get('file').name, 'reference.png');
});

test('Batch JSONL retains file IDs, grouping and a 24-hour completion window', async () => {
  const { provider, calls } = mock((call, index) => index === 1 ? json({ id: 'file-batch1' }) : json({ id: 'batch_one', status: 'validating' }));
  const batchTask = { ...task, model: 'gpt-image-2.5-flare' };
  const result = await provider.submitBatch([
    { id: 'job-a', task: batchTask, inputAssets: { references: [fileAsset], markup: fileAsset } },
    { id: 'job-b', task: batchTask, inputAssets: { references: [fileAsset] } },
  ], { requestId: 'batch-request-1' });
  assert.equal(result.id, 'batch_one');
  assert.equal(calls[0].body.get('purpose'), 'batch');
  const lines = (await calls[0].body.get('file').text()).trim().split('\n').map(JSON.parse);
  assert.equal(lines[0].custom_id, 'job-a');
  assert.equal(lines[0].url, '/v1/images/edits');
  assert.deepEqual(lines[0].body.images, [{ file_id: 'file-ref1' }]);
  assert.deepEqual(lines[0].body.markup, { file_id: 'file-ref1' });
  const create = JSON.parse(calls[1].body);
  assert.equal(create.input_file_id, 'file-batch1');
  assert.equal(create.completion_window, '24h');
  assert.equal(create.output_expires_after.seconds, 2592000);
});

test('unsupported Batch models, duplicate IDs and mixed endpoints fail before upload', async () => {
  const { provider, calls } = mock(() => json({}));
  await assert.rejects(provider.submitBatch([{ id: 'a', task }]), e => e.code === 'batch_model_unsupported');
  const batchTask = { ...task, model: 'gpt-image-2.5-flare' };
  await assert.rejects(provider.submitBatch([{ id: 'a', task: batchTask }, { id: 'a', task: batchTask }]), e => e.code === 'invalid_batch_job_id');
  await assert.rejects(provider.submitBatch([{ id: 'a', task: batchTask }, { id: 'b', task: batchTask, inputAssets: { references: [fileAsset] } }]), e => e.code === 'batch_group_mismatch');
  assert.equal(calls.length, 0);
});

test('Batch output import preserves successful items alongside safe errors', async () => {
  const entries = [
    { custom_id: 'a', response: { status_code: 200, body: image('webp') } },
    { custom_id: 'b', error: { code: 'batch_expired', message: 'private detail' } },
    { custom_id: 'c', response: { status_code: 400, body: { error: { code: 'invalid_request_error', message: 'private detail' } } } },
  ];
  const text = entries.map(JSON.stringify).join('\n') + '\n';
  const parsed = parseBatchOutputs(text);
  assert.equal(parsed[0].outputs[0].mime, 'image/webp');
  assert.equal(parsed[1].error.code, 'batch_expired');
  assert.equal(parsed[2].error.status, 400);
  assert.equal(JSON.stringify(parsed).includes('private detail'), false);
  let active = 0;
  let maxActive = 0;
  const ids = [];
  const { provider } = mock(() => new Response(text));
  const result = await provider.getFileContent('file-batch-output', { onEntry: async item => {
    active++;
    maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    ids.push(item.custom_id);
    active--;
  } });
  assert.deepEqual(result, { processed: 3 });
  assert.deepEqual(ids, ['a', 'b', 'c']);
  assert.equal(maxActive, 1);
});

test('large response declarations and malformed base64 fail without fetching result URLs', async () => {
  const { provider } = mock(() => new Response('{}', { headers: { 'Content-Length': String(60 * 1024 * 1024) } }));
  await assert.rejects(provider.generateDirect(task), e => e.code === 'provider_response_limit');
  assert.throws(() => normalizeResponse({ status: 'completed', output: [{ type: 'image_generation_call', result: '<html>' }] }), e => e.code === 'invalid_image_output');
});
