export async function toWave(file, { start = '', end = '' } = {}) {
    const context = new AudioContext();
    let decoded;
    try {
        decoded = await context.decodeAudioData(await file.arrayBuffer());
    }
    catch {
        throw new Error('このブラウザでは素材を読み込めません。WAV・MP3、またはMP4（AAC音声）で選び直してください。');
    }
    finally {
        await context.close();
    }
    const from = start === '' ? 0 : Number(start), to = end === '' ? decoded.duration : Number(end);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to > decoded.duration + .05)
        throw new Error('開始・終了の範囲を確認してください。');
    if (to - from > 270)
        throw new Error('抽出範囲を270秒以内に指定してください。');
    const frames = Math.round((Math.min(to, decoded.duration) - from) * 48000), offline = new OfflineAudioContext(1, frames, 48000), source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0, from, to - from);
    const audio = await offline.startRendering();
    return { file: new File([waveBytes(audio.getChannelData(0))], file.name.replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav' }), duration: audio.duration, sourceDuration: decoded.duration };
}
export function waveBytes(pcm) { const out = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(out), str = (i, s) => [...s].forEach((x, n) => v.setUint8(i + n, x.charCodeAt(0))); str(0, 'RIFF'); v.setUint32(4, out.byteLength - 8, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, pcm.length * 2, true); for (let i = 0; i < pcm.length; i++) {
    const s = Math.min(1, Math.max(-1, pcm[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 32768 : s * 32767, true);
} return out; }
