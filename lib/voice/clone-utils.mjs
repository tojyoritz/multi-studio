import path from 'node:path';
export const AUDIO_TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', opus: 'audio/ogg', ogg: 'audio/ogg', flac: 'audio/flac' };
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const idPattern = /^[a-f\d]{32}$/i;
export function validateCloneInput(input) {
    if (input.rights_confirmed !== true)
        throw new Error('本人の声、または利用許可を得た声であることを確認してください。');
    if (!uuid.test(input.request_id || ''))
        throw new Error('画面を更新してやり直してください。');
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 100 || /[\x00-\x1f]/.test(input.title))
        throw new Error('声の名前を1〜100文字で入力してください。');
    if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > 5)
        throw new Error('音声を1〜5ファイル選んでください。');
    let total = 0;
    for (const f of input.files) {
        const ext = path.extname(f.name || '').slice(1).toLowerCase();
        if (!Object.hasOwn(AUDIO_TYPES, ext))
            throw new Error('WAV・MP3・M4A・OPUS・OGG・FLACを選んでください。');
        if (!Buffer.isBuffer(f.bytes) || !f.bytes.length || f.bytes.length > 26000000)
            throw new Error('抽出後の音声は1ファイル26MBまでです。');
        total += f.bytes.length;
    }
    if (total > 60000000)
        throw new Error('ファイルの合計は60MBまでです。');
    return input.title.trim();
}
export function safeUploadUrl(value) {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || u.hash || !(/^[a-f\d]{32}\.r2\.cloudflarestorage\.com$/i.test(u.hostname) || u.hostname === 'fish.audio' || u.hostname.endsWith('.fish.audio')))
        throw new Error('Fish Audioのアップロード先を確認できませんでした。');
    return u;
}
function displayText(value) {
    if (typeof value === 'string')
        return value.slice(0, 6000);
    if (Array.isArray(value))
        return value.map(displayText).filter(Boolean).join('\n').slice(0, 6000);
    if (value && typeof value === 'object')
        return displayText(value.text || value.message || value.description || value.prompt || value.reason || Object.values(value));
    return '';
}
export function parseCloneResult(raw) {
    const status = String(raw?.status || raw?.state || '').toLowerCase();
    const model = raw?.voice || raw?.model || raw;
    const id = model?.id || model?._id || raw?.voice_id || raw?.model_id;
    const preflight = raw?.preflight_id || raw?.verification?.preflight_id;
    const info = { instructions: displayText(raw?.instructions || raw?.message), warnings: displayText(raw?.warnings || raw?.quality_warnings), prompt: displayText(raw?.verification_prompt || raw?.verification_text || raw?.prompt || raw?.text_to_read || raw?.verification?.prompt || raw?.verification?.text) };
    if (idPattern.test(id || '') && !['failed', 'error', 'quality_warning', 'verification_required'].includes(status))
        return { ...info, state: 'created', voice_id: id.toLowerCase() };
    if (status === 'quality_warning' && typeof preflight === 'string')
        return { ...info, state: 'quality_warning', preflight_id: preflight };
    if (status === 'verification_required' && typeof preflight === 'string')
        return { ...info, state: 'verification_required', preflight_id: preflight };
    return { ...info, state: 'needs_attention', ...(typeof preflight === 'string' ? { preflight_id: preflight } : {}) };
}
