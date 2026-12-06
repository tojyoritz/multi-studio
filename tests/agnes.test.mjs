import test from 'node:test';
import assert from 'node:assert/strict';
import { agnesModel, agnesStatus, trialEnabled, agnesQuote, agnesGenerate, agnesCheck, agnesState, agnesOutputUrl } from '../lib/media/agnes.mjs';
import { validateInput } from '../lib/media/core.mjs';
const env = { AGNES_API_KEY: 'test-only-not-real', AGNES_FLASH_TRIAL_ENABLED: 'true', AGNES_FLASH_PRICE_RECHECK_AT: new Date(Date.now() + 3600000).toISOString() };
class Store {
    data = new Map();
    async get(k, i) { return this.data.get(k + i); }
    async put(k, i, v) { this.data.set(k + i, structuredClone(v)); }
    async lock() { return 'lock'; }
    async unlock() { }
}
test('Agnes unknown quota is never zero or an invented percentage', () => { const s = agnesStatus({}); assert.equal(s.amount, null); assert.equal(s.percent, null); assert.equal(s.configured, false); assert.equal(s.trial_free, false); });
test('trial requires explicit eligibility confirmation and local price recheck deadline', () => { assert.equal(trialEnabled({}), false); assert.equal(trialEnabled({ ...env, AGNES_FLASH_PRICE_RECHECK_AT: '2020-01-01' }), false); assert.equal(trialEnabled(env), true); });
test('Flash input limits cannot select paid models or unsupported media', () => { for (const input of [{ prompt: 'hello', seconds: '13' }, { prompt: 'hello', size: '1080P' }, { prompt: 'hello', model: 'agnes-video-2.5' }, { prompt: 'hello', videos: [] }])
    assert.throws(() => validateInput(agnesModel, input)); assert.equal(validateInput(agnesModel, { prompt: 'hello', seconds: '4' }).seconds, '4'); });
test('Agnes proxy rejects external and private hosts', () => { assert.equal(agnesOutputUrl('https://cdn.agnes-ai.com/a.mp4').hostname, 'cdn.agnes-ai.com'); for (const u of ['https://127.0.0.1/a', 'https://agnes-ai.com.evil.test/a', 'http://agnes-ai.com/a', 'https://u:p@agnes-ai.com/a'])
    assert.throws(() => agnesOutputUrl(u)); });
test('status parsing is bounded', () => { assert.equal(agnesState({ status: 'in_progress' }), 'running'); assert.throws(() => agnesState({ status: 'magic' })); });
test('create exact free Flash model, poll result and consume quote once', async () => { const store = new Store(), q = await agnesQuote(store, env, { prompt: 'test', seconds: '4' }); let posts = 0; const original = globalThis.fetch; globalThis.fetch = async (url, opts) => { if (opts.method === 'POST') {
    posts++;
    const b = JSON.parse(opts.body);
    assert.equal(b.model, 'agnes-video-2.5-flash');
    assert.equal(b.mode, 'text');
    assert.equal(b.size, '720P');
    return Response.json({ id: 'task1', video_id: 'vid1', status: 'queued' });
} assert.match(url, /video_id=vid1&model_name=agnes-video-2.5-flash/); return Response.json({ id: 'task1', status: 'completed', progress: 100, url: 'https://cdn.agnes-ai.com/video.mp4' }); }; try {
    const i = { quote_id: q.id, request_id: crypto.randomUUID(), max_micro_usd: 0 };
    const j = await agnesGenerate(store, env, i);
    assert.equal(j.state, 'queued');
    await agnesGenerate(store, env, i);
    assert.equal(posts, 1);
    await assert.rejects(agnesGenerate(store, env, { ...i, request_id: crypto.randomUUID() }), /使用済み/);
    assert.equal(posts, 1);
    const done = await agnesCheck(store, env, j);
    assert.equal(done.state, 'completed');
    assert.equal(done.outputs.length, 1);
    assert.equal(done.charge, null);
}
finally {
    globalThis.fetch = original;
} });
test('uncertain create is never automatically retried', async () => { const store = new Store(), q = await agnesQuote(store, env, { prompt: 'test' }), i = { quote_id: q.id, request_id: crypto.randomUUID(), max_micro_usd: 0 }; let calls = 0; const original = globalThis.fetch; globalThis.fetch = async () => { calls++; throw new Error('network'); }; try {
    await assert.rejects(agnesGenerate(store, env, i));
    assert.equal((await store.get('media_jobs', i.request_id)).state, 'unconfirmed');
    await agnesGenerate(store, env, i);
    assert.equal(calls, 1);
}
finally {
    globalThis.fetch = original;
} });
test('edge fetch uses manual redirects and rejects redirection', async () => { const { agnesCall } = await import('../lib/media/agnes.mjs'); const original = globalThis.fetch; globalThis.fetch = async (url, opts) => { assert.equal(opts.redirect, 'manual'); return new Response('', { status: 302, headers: { location: 'https://example.com' } }); }; try {
    await assert.rejects(agnesCall(env, '/v1/videos', { prompt: 'test' }), /HTTP 302/);
}
finally {
    globalThis.fetch = original;
} });
test('definite provider rejection is failed with safe retry information', async () => { const store = new Store(), q = await agnesQuote(store, env, { prompt: 'test' }), i = { quote_id: q.id, request_id: crypto.randomUUID(), max_micro_usd: 0 }; const original = globalThis.fetch; globalThis.fetch = async () => Response.json({ error: { code: 'rate_limit', message: 'Too many requests secret-should-not-be-echoed' } }, { status: 429, headers: { 'retry-after': '30' } }); try {
    await assert.rejects(agnesGenerate(store, env, i), e => { assert.match(e.message, /30 秒/); assert.doesNotMatch(e.message, /secret-should/); return true; });
    const j = await store.get('media_jobs', i.request_id);
    assert.equal(j.state, 'failed');
    assert.deepEqual(j.provider_error, { status: 429, category: 'rate_limit', retry_after_seconds: 30 });
}
finally {
    globalThis.fetch = original;
} });
test('server cooldown prevents repeat quote and create', async () => { const store = new Store(); await store.put('media_settings', 'agnes_retry_at', Date.now() + 60000); await assert.rejects(agnesQuote(store, env, { prompt: 'test' }), /待機時間中/); await assert.rejects(agnesGenerate(store, env, {}), /待機時間中/); });
test('Flash references validate 1–5 reachable HTTPS URLs and mode', async () => { const { agnesInput } = await import('../lib/media/agnes.mjs'); const good = agnesInput({ prompt: 'test', mode: 'reference', refs: 'https://cdn.example.com/one.png\nhttps://cdn.example.com/two.png' }); assert.equal(good.images.length, 2); assert.equal(good.refs, undefined); assert.throws(() => agnesInput({ prompt: 'test', mode: 'reference' })); assert.throws(() => agnesInput({ mode: 'text', refs: 'https://cdn.example.com/a.png' })); assert.throws(() => agnesInput({ mode: 'reference', refs: Array(6).fill('https://cdn.example.com/a').join('\n') })); for (const u of ['http://example.com/a', 'https://127.0.0.1/a', 'https://localhost/a', 'https://user:pass@example.com/a', 'https://host.internal/a'])
    assert.throws(() => agnesInput({ mode: 'reference', refs: u })); });
