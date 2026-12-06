import test from 'node:test';
import assert from 'node:assert/strict';
import { Creator } from '../lib/voice/creator.mjs';
import { waveBytes } from '../web/engine/wave.mjs';
const requestId = '33333333-3333-4333-8333-333333333333';
const voiceId = 'a'.repeat(32);
function fixture() {
    const records = new Map(), calls = [];
    let unlocked = false;
    const store = { get: async (k, id) => structuredClone(records.get(`${k}/${id}`) ?? null), put: async (k, id, v) => { records.set(`${k}/${id}`, structuredClone(v)); return v; }, lock: async () => 'lock', unlock: async () => { unlocked = true; } };
    const bridge = { call: async (name, args) => { calls.push({ name, args }); if (name === 'get_upload_url')
            return { upload_url: 'https://upload.fish.audio/sample?signed=SECRET', file_url: 'https://fish.audio/sample.wav' }; if (name === 'create_voice_clone')
            return { voice_id: voiceId }; if (name === 'get_voice')
            return { id: voiceId, title: 'Test' }; throw new Error('Unexpected provider action'); } };
    const input = { request_id: requestId, title: 'Test', rights_confirmed: true, files: [{ name: 'sample.wav', bytes: Buffer.from(waveBytes(new Float32Array(48000 * 10))) }] };
    return { creator: new Creator(store, bridge), records, calls, input, get unlocked() { return unlocked; } };
}
for (const status of [301, 302, 303, 307, 308])
    test(`voice upload rejects HTTP ${status} without following or creating a voice`, async (t) => {
        const f = fixture(), requests = [];
        t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url: String(url), options }); return new Response(null, { status, headers: { location: 'https://attacker.invalid/collect' } }); });
        await assert.rejects(f.creator.start(f.input));
        assert.equal(requests.length, 1);
        assert.equal(requests[0].options.redirect, 'manual');
        assert.equal(requests[0].options.method, 'PUT');
        assert.equal(requests[0].options.headers['Content-Type'], 'audio/wav');
        assert.deepEqual(f.calls.map(x => x.name), ['get_upload_url']);
        const job = f.records.get(`jobs/${requestId}`);
        assert.equal(job.state, 'failed');
        assert.equal(job.visibility, 'private');
        assert.equal(f.unlocked, true);
        assert.equal(JSON.stringify(job).includes('SECRET'), false);
        assert.equal(JSON.stringify(job).includes('attacker.invalid'), false);
        const prior = await f.creator.start(f.input);
        assert.equal(prior.state, 'failed');
        assert.equal(requests.length, 1);
        assert.deepEqual(f.calls.map(x => x.name), ['get_upload_url']);
    });
test('HTTP 200 upload creates one private voice with manual redirect policy', async (t) => {
    const f = fixture(), requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => { requests.push({ url: String(url), options }); return new Response(null, { status: 200 }); });
    const result = await f.creator.start(f.input);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.redirect, 'manual');
    assert.equal(result.state, 'created');
    assert.equal(result.voice_id, voiceId);
    assert.equal(f.unlocked, true);
    assert.deepEqual(f.calls.map(x => x.name), ['get_upload_url', 'create_voice_clone', 'get_voice']);
    const creation = f.calls.find(x => x.name === 'create_voice_clone');
    assert.equal(creation.args.visibility, 'private');
    assert.equal(creation.args.confirm_voice_rights, true);
    assert.deepEqual(creation.args.audio_urls, ['https://fish.audio/sample.wav']);
    assert.equal(JSON.stringify(f.records.get(`jobs/${requestId}`)).includes('SECRET'), false);
    await f.creator.start(f.input);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.redirect, 'manual');
    assert.equal(f.calls.filter(x => x.name === 'create_voice_clone').length, 1);
});
test('upload fetch throwing before provider creation persists failed and never invokes clone', async (t) => {
    const f = fixture();
    let uploads = 0;
    t.mock.method(globalThis, 'fetch', async () => { uploads++; throw new TypeError('redirect: error is not supported; use follow or manual'); });
    await assert.rejects(f.creator.start(f.input), /redirect: error is not supported/);
    assert.equal(uploads, 1);
    assert.deepEqual(f.calls.map(x => x.name), ['get_upload_url']);
    assert.equal(f.records.get(`jobs/${requestId}`).state, 'failed');
    assert.equal(f.unlocked, true);
    const prior = await f.creator.start(f.input);
    assert.equal(prior.state, 'failed');
    assert.equal(uploads, 1);
    assert.equal(f.calls.some(x => x.name === 'create_voice_clone'), false);
});
