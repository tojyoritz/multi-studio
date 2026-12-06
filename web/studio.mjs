import { MODELS, normalizeTask } from './engine/image-options.mjs';
import { validateInput } from './engine/video-options.mjs';
import { videoModels } from './engine/presets.mjs';
import { compileText } from './engine/dialogue.mjs';
import { waveBytes, toWave } from './engine/wave.mjs';
import { calibration, drawWave, draw } from './engine/art.mjs';
const $ = id => document.getElementById(id);
const modes = {
    voice: { index: '01', title: 'Dialogue & audio', label: 'Dialogue line', note: 'Compile a performance note with your script. Convert a local recording to mono WAV, or try the calibration tone.', brief: 'Station four is listening. Send the next signal.', run: 'Prepare audio', out: 'Dialogue + audio', code: 'VOICE' },
    image: { index: '02', title: 'Image brief', label: 'Creative brief', note: 'Frame a visual direction and export a still. The local proof is procedural, not an AI generation.', brief: 'An orbital instrument, charted in luminous contour lines.', run: 'Build proof', out: 'Orbit study', code: 'IMAGE' },
    video: { index: '03', title: 'Motion study', label: 'Shot brief', note: 'Check framing and timing before generation. Play a seamless procedural loop, or save it as a local clip.', brief: 'A slow orbit around a folded ring of light.', run: 'Build motion proof', out: 'Orbit in motion', code: 'MOTION' }
};
const drafts = new Map();
let mode = 'image', state = null, revision = 0, frame = 0, playing = false, recording = false, preparing = false, audioURL = null;
const setText = (id, v) => $(id).textContent = v;
function clearAudio() { const a = $('audio'); a.pause(); a.removeAttribute('src'); a.load(); a.hidden = true; if (audioURL) {
    URL.revokeObjectURL(audioURL);
    audioURL = null;
} }
function stop() { playing = false; cancelAnimationFrame(frame); $('play').textContent = 'Play preview'; }
function setBusy(yes) { recording = yes; document.querySelectorAll('nav button,#form button,#form input,#form select,#form textarea,#export,#plan,#play').forEach(b => b.disabled = yes); if (!yes) {
    $('export').disabled = !state;
    $('plan').disabled = !state;
} }
function dirty() { revision++; state = null; stop(); clearAudio(); $('plan').disabled = $('export').disabled = true; $('play').hidden = true; setText('pill', 'DRAFT'); setText('status', 'Changed. Build the proof to enable exports.'); }
function show(m) { if (recording)
    return; if (modes[m] === undefined)
    return; if ($('brief').value.trim())
    drafts.set(mode, $('brief').value); mode = m; stop(); clearAudio(); revision++; state = null; const c = modes[m]; for (const b of document.querySelectorAll('[data-mode]'))
    b.setAttribute('aria-pressed', String(b.dataset.mode === m)); setText('counter', c.index + ' / 03'); setText('tool-title', c.title); setText('brief-label', c.label); setText('explanation', c.note); $('brief').value = drafts.get(m) || c.brief; setText('run', c.run + ' ↗'); setText('monitor-label', c.index + ' / ' + c.code); setText('out-title', c.out); setText('pill', 'PREVIEW'); setText('output-kicker', m === 'voice' ? 'CALIBRATION WAVEFORM' : 'LOCAL PROCEDURAL PROOF'); setText('status', ''); $('voice-fields').hidden = m !== 'voice'; $('visual-fields').hidden = m === 'voice'; $('duration-wrap').hidden = m !== 'video'; $('plan').disabled = $('export').disabled = true; $('play').hidden = true; setText('export', m === 'voice' ? 'Export WAV' : m === 'image' ? 'Export PNG' : 'Record clip'); setText('out-note', m === 'voice' ? 'Preview uses a synthetic test tone, not a generated or cloned voice.' : 'Workspace preview. Build to check the brief and enable file exports.'); if (m === 'voice')
    drawWave($('art'), calibration(), 'CALIBRATION / 48 kHz');
else
    draw($('art'), visual()); }
function visual() { return { text: $('brief').value.trim(), ratio: $('ratio').value, palette: $('palette').value, mode }; }
async function prepare() {
    if (recording || preparing)
        return;
    preparing = true;
    const seq = ++revision;
    const c = modes[mode];
    stop();
    try {
        const v = visual();
        if (!v.text)
            throw Error('Enter a brief first.');
        let next;
        const canvas = $('art');
        if (mode === 'voice') {
            const language = $('language').value, direction = $('direction').value.trim();
            const compiled = compileText({ language, text: v.text, direction, model: 'drama-3' });
            let blob, pcm, kind;
            const file = $('file').files[0];
            if (file) {
                if (file.size > 20 * 1024 * 1024)
                    throw Error('Choose an audio file under 20 MB.');
                const out = await toWave(file, { start: $('trim-in').value, end: $('trim-out').value });
                if (seq !== revision)
                    return;
                blob = out.file;
                const raw = new DataView(await blob.arrayBuffer());
                pcm = new Float32Array((raw.byteLength - 44) / 2);
                for (let i = 0; i < pcm.length; i++)
                    pcm[i] = raw.getInt16(44 + i * 2, true) / 32768;
                kind = 'Converted local audio';
            }
            else {
                pcm = calibration();
                blob = new Blob([waveBytes(pcm)], { type: 'audio/wav' });
                kind = 'Calibration tone';
            }
            if (seq !== revision)
                return;
            drawWave(canvas, pcm, kind.toUpperCase() + ' / 48 kHz · MONO');
            clearAudio();
            audioURL = URL.createObjectURL(blob);
            $('audio').src = audioURL;
            $('audio').hidden = false;
            next = { blob, plan: { mode, language, compiled, duration: pcm.length / 48000, audio: kind } };
            setText('out-note', compiled);
            setText('out-title', kind);
            setText('status', kind + ' ready · ' + (pcm.length / 48000).toFixed(1) + ' s · 48 kHz mono WAV. No speech was generated.');
        }
        else if (mode === 'image') {
            const size = { '16:9': '2048x1152', '1:1': '1024x1024', '9:16': '1152x2048' }[v.ratio];
            const checked = normalizeTask({ model: MODELS[0].id, prompt: v.text, size, output_format: 'png' });
            draw(canvas, v);
            next = { view: v, plan: { mode, provider_reached: false, brief: checked.prompt, preset: checked.model, intended_size: checked.size, proof_pixels: [canvas.width, canvas.height], palette: v.palette } };
            setText('out-note', v.text);
            setText('status', 'Image brief checked · ' + canvas.width + ' × ' + canvas.height + ' local PNG ready.');
        }
        else {
            const duration = Number($('duration').value), model = videoModels[0];
            const input = validateInput(model, { prompt: v.text, duration, aspect_ratio: v.ratio });
            next = { view: v, seconds: duration, plan: { mode, preset: model.name, provider_reached: false, input, palette: v.palette } };
            draw(canvas, v);
            $('play').hidden = false;
            setText('out-note', v.text);
            setText('status', 'Motion brief checked · ' + duration + ' s · ' + v.ratio + ' · local loop ready.');
        }
        state = next;
        setText('pill', 'READY');
        $('plan').disabled = false;
        $('export').disabled = mode === 'video' && !canRecord();
        if (mode === 'video' && !canRecord())
            setText('status', 'Loop ready. This browser supports playback and JSON, not clip recording.');
    }
    catch (e) {
        if (seq === revision) {
            state = null;
            $('export').disabled = $('plan').disabled = true;
            setText('status', e.message || 'Could not prepare this proof.');
        }
    }
    finally {
        preparing = false;
    }
}
function canRecord() { return typeof MediaRecorder === 'function' && typeof $('art').captureStream === 'function' && ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].some(c => MediaRecorder.isTypeSupported(c)); }
function save(blob, name) { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
function animate() { if (!state?.view)
    return; stop(); playing = true; $('play').textContent = 'Pause preview'; let start, last = -Infinity; function tick(ms) { if (!playing || !state?.view)
    return; start ??= ms; if (ms - last >= 1000 / 30 - 1) {
    draw($('art'), state.view, ((ms - start) / (1000 * state.seconds)) % 1);
    last = ms;
} frame = requestAnimationFrame(tick); } frame = requestAnimationFrame(tick); }
function record() {
    if (!canRecord() || recording || !state)
        return;
    const s = state, canvas = $('art');
    let stream, rec, timer;
    try {
        stop();
        draw(canvas, s.view, 0);
        stream = canvas.captureStream(24);
        const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find(c => MediaRecorder.isTypeSupported(c));
        rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2400000 });
        const chunks = [];
        let failed = false;
        const cleanup = () => { clearTimeout(timer); stream.getTracks().forEach(t => t.stop()); stop(); setBusy(false); draw(canvas, s.view, 0); };
        rec.ondataavailable = e => { if (e.data.size)
            chunks.push(e.data); };
        rec.onerror = () => { failed = true; cleanup(); setText('status', 'Recording failed. Your plan is still available.'); };
        rec.onstop = () => { cleanup(); if (failed || !chunks.length)
            return; save(new Blob(chunks, { type: mime }), 'multi-studio-motion.' + (mime.includes('mp4') ? 'mp4' : 'webm')); setText('status', 'Local clip exported. No provider was contacted.'); };
        rec.start();
        setBusy(true);
        setText('status', 'Recording the local loop. Keep this tab visible.');
        animate();
        timer = setTimeout(() => { if (rec.state !== 'inactive')
            rec.stop(); }, s.seconds * 1000);
    }
    catch {
        stream?.getTracks().forEach(t => t.stop());
        setBusy(false);
        setText('status', 'Recording unavailable. Save the motion plan instead.');
    }
}
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => show(b.dataset.mode));
$('form').addEventListener('input', () => { if (!recording)
    dirty(); });
$('form').addEventListener('submit', e => { e.preventDefault(); void prepare(); });
$('play').onclick = () => playing ? stop() : animate();
$('export').onclick = () => { if (!state || recording)
    return; if (mode === 'video') {
    record();
    return;
} if (mode === 'voice') {
    save(state.blob, 'multi-studio-audio.wav');
    setText('status', '48 kHz mono PCM WAV exported.');
    return;
} $('art').toBlob(b => { if (b) {
    save(b, 'multi-studio-proof.png');
    setText('status', 'PNG exported from the local proof.');
} }, 'image/png'); };
$('plan').onclick = () => { if (state) {
    save(new Blob([JSON.stringify({ version: 1, ...state.plan }, null, 2) + '\n'], { type: 'application/json' }), 'multi-studio-' + mode + '.json');
    setText('status', 'Validated plan exported as JSON.');
} };
document.addEventListener('visibilitychange', () => { if (document.hidden && !recording)
    stop(); });
window.addEventListener('pagehide', () => { stop(); clearAudio(); });
show('image');
