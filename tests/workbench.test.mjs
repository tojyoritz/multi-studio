import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deskServer } from '../serve.mjs';
import { compileText } from '../web/engine/dialogue.mjs';
import { normalizeTask, MODELS } from '../web/engine/image-options.mjs';
import { validateInput, allowedInputs } from '../web/engine/video-options.mjs';
import { presets, videoModels } from '../web/engine/presets.mjs';
import { calibration, seedFor, sizes } from '../web/engine/art.mjs';
import { waveBytes } from '../web/engine/wave.mjs';
import { inspectWave } from '../lib/voice/audio.mjs';
test('three languages compile with optional stage directions', () => { for (const [language, text] of [['en', 'Listen.'], ['ja', '聞いて。'], ['zh', '请听。']])
    assert.equal(compileText({ language, text, model: 'drama-3', direction: 'quiet' }), '[quiet] ' + text); assert.throws(() => compileText({ language: 'en', model: 'drama-3', text: 'Hi', direction: '[bad]' })); });
test('generated calibration is a real two-second canonical WAV and finite', () => { const p = calibration(); assert.equal(inspectWave(waveBytes(p)).duration, 2); assert.ok(p.every(x => isFinite(x) && Math.abs(x) <= 1)); assert.ok(p.some(x => Math.abs(x) > .5)); });
test('every public aspect ratio has valid still and motion plan', () => { for (const [ratio, size] of [['16:9', '2048x1152'], ['1:1', '1024x1024'], ['9:16', '1152x2048']]) {
    assert.ok(sizes[ratio]);
    assert.equal(normalizeTask({ model: MODELS[0].id, size, prompt: 'A ribbon' }).size, size);
    assert.equal(validateInput(videoModels[0], { duration: 5, prompt: 'A loop', aspect_ratio: ratio }).aspect_ratio, ratio);
} assert.equal(presets.length, 6); });
test('brief seed is stable and varies across Unicode inputs', () => { assert.equal(seedFor('渦'), seedFor('渦')); assert.notEqual(seedFor('渦'), seedFor('波')); });
test('schema fields are scalar even when an image-count option is named', () => { const properties = { num_images: { type: 'object' }, size: { type: 'string' }, webhook_url: { type: 'string' } }; assert.deepEqual(Object.keys(allowedInputs({ properties })), ['size']); });
test('shell advertises offline boundary and does not embed third-party sources', async () => { const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8'); assert.match(html, /PROVIDERS OFF/); assert.doesNotMatch(html, /(?:src|href)="https?:/); assert.match(html, /role="status"/); });
test('static server exposes only public GET/HEAD files, no paid routes', async () => { const app = deskServer(); await new Promise((ok, no) => { app.once('error', no); app.listen(0, '127.0.0.1', ok); }); try {
    const base = 'http://127.0.0.1:' + app.address().port;
    for (const [url, method, status] of [['/', 'GET', 200], ['/studio.mjs', 'HEAD', 200], ['/engine/presets.mjs', 'GET', 200], ['/lib/images/provider.mjs', 'GET', 404], ['/.env', 'GET', 404], ['/api/generate', 'POST', 405]]) {
        const res = await fetch(base + url, { method });
        assert.equal(res.status, status, url);
        await res.arrayBuffer();
    }
}
finally {
    await new Promise(resolve => app.close(resolve));
} });
