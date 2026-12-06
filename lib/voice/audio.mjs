export function inspectWave(bytes) {
    const b = new Uint8Array(bytes), v = new DataView(b.buffer, b.byteOffset, b.byteLength), s = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
    if (b.length < 44 || s(0, 4) !== 'RIFF' || s(8, 4) !== 'WAVE')
        throw new Error('音声をWAVに変換して選び直してください。');
    let rate, channels, bits, format, data;
    for (let i = 12; i + 8 <= b.length;) {
        const size = v.getUint32(i + 4, true);
        if (i + 8 + size > b.length)
            throw new Error('WAVが破損しています。');
        if (s(i, 4) === 'fmt ' && size >= 16) {
            format = v.getUint16(i + 8, true);
            channels = v.getUint16(i + 10, true);
            rate = v.getUint32(i + 12, true);
            bits = v.getUint16(i + 22, true);
        }
        if (s(i, 4) === 'data')
            data = size;
        i += 8 + size + (size % 2);
    }
    if (format !== 1 || channels !== 1 || rate !== 48000 || bits !== 16 || !data)
        throw new Error('48kHz・16bit・モノラルのWAVを選んでください。');
    return { duration: data / (rate * 2), sample_rate: rate, channels, sample_bits: bits };
}
