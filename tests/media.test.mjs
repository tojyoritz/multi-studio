import test from 'node:test';
import assert from 'node:assert/strict';
import { ratio, pikaBalance, allowedInputs, validateInput, safeOutputs, allowedMediaUrl, verifyJobEnvelope, verifyQuote } from '../lib/media/core.mjs';
import { presets as models } from '../web/engine/presets.mjs';
import { mediaQuote } from '../lib/media/service.mjs';
test('unknown balances are not zero percent', () => { assert.equal(ratio(null, 100), null); assert.equal(ratio(0, 100), 0); assert.equal(ratio(20, null), null); assert.equal(ratio(20, 0), null); });
test('prepaid balance uses explicit baseline', () => { const b = pikaBalance({ balance_micro_usd: 5000000 }, 10); assert.equal(b.amount, 5); assert.equal(b.percent, 50); assert.equal(pikaBalance({ balance_micro_usd: 5000000 }).percent, null); });
test('postpaid balance uses remaining cycle not prepaid sum', () => { const b = pikaBalance({ balance_micro_usd: 9000000, postpaid: { active: true, cycle: { remaining_micro_usd: 1000000, limit_micro_usd: 4000000 } } }, 10); assert.equal(b.amount, 1); assert.equal(b.percent, 25); });
test('all six current model schemas support exact text prompt', () => { assert.equal(models.length, 6); for (const m of models)
    assert.equal(validateInput(m, { prompt: 'hello', ...(m.schema.required.includes('duration') ? { duration: 5 } : {}) }).prompt, 'hello'); });
test('generation rejects URLs, webhooks and unknown parameters', () => { const m = models[0]; assert.throws(() => validateInput(m, { prompt: 'ok', webhook_url: 'https://example.com' })); assert.throws(() => validateInput(m, { prompt: 'ok', api_key: 'secret' })); assert.throws(() => validateInput(m, { prompt: ' ' })); assert.throws(() => validateInput(m, { prompt: 'ok', duration: 999 })); assert.throws(() => validateInput(m, { prompt: 'ok', rewrite: 'true' })); assert.equal(allowedInputs(m.schema).webhook_url, undefined); });
test('models retain distinct API parameter names', () => { assert.ok(allowedInputs(models[0].schema).aspect_ratio); assert.ok(allowedInputs(models[1].schema).ratio); assert.ok(allowedInputs(models[2].schema).ratio); });
test('safe output URLs exclude scripts and credentials', () => { assert.deepEqual(safeOutputs({ media_type: 'image', images: [{ url: 'javascript:alert(1)' }, { url: 'https://user:pass@example.com/a' }] }), []); assert.equal(safeOutputs({ media_type: 'image', images: [{ url: 'https://example.com/a.png' }] })[0].url, 'https://example.com/a.png'); assert.equal(safeOutputs({ media_type: 'video', video: { url: 'https://example.com/a.mp4' }, stems: [{ url: 'https://example.com/a.wav', content_type: 'audio/wav' }] })[1].type, 'audio'); });
test('no API key stops a quote without invoking a provider', async () => { await assert.rejects(mediaQuote({}, {}, { model: models[0].id, input: { prompt: 'Offline check', duration: 5 } }), /生成は実行されません/); });
test('media proxy enforces provider host and HTTPS', () => { assert.equal(allowedMediaUrl('https://cdn.pika.art/a').hostname, 'cdn.pika.art'); for (const u of ['http://pika.art/a', 'https://pika.art.evil.test/a', 'https://127.0.0.1/a', 'https://user:secret@pika.art/a'])
    assert.throws(() => allowedMediaUrl(u)); });
test('inherited properties cannot enter provider input', () => { assert.throws(() => validateInput(models[0], JSON.parse('{"prompt":"ok","__proto__":{"a":1}}'))); assert.throws(() => validateInput(models[0], { prompt: 'ok', constructor: 'x' })); });
test('fresh quote fails closed for invalid prices', () => { for (const v of [undefined, null, -1, NaN, '1'])
    assert.throws(() => verifyQuote({ micro_usd: v })); assert.equal(verifyQuote({ micro_usd: 0 }).micro_usd, 0); });
test('provider envelope must have matching id and known state', () => { assert.throws(() => verifyJobEnvelope({})); assert.throws(() => verifyJobEnvelope({ id: 'x', status: 'unknown' })); assert.throws(() => verifyJobEnvelope({ id: 'x', status: 'completed' }, 'other')); assert.equal(verifyJobEnvelope({ id: 'x', status: 'queued' }).id, 'x'); });
test('null/malformed provider balances never become zero or fall back', () => { for (const raw of [{ balance_micro_usd: null }, { balance_micro_usd: '0' }, {}, { balance_micro_usd: 1000000, postpaid: { active: true } }]) {
    const b = pikaBalance(raw, 10);
    assert.equal(b.amount, null);
    assert.equal(b.percent, null);
} });
