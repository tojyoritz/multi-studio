export function voiceId(value) {
    if (typeof value !== 'string')
        throw new Error('Fish AudioのURLまたは声IDを入力してください。');
    const text = value.trim();
    if (/^[a-f\d]{32}$/i.test(text))
        return text.toLowerCase();
    try {
        const url = new URL(text);
        if (url.protocol !== 'https:' || !['fish.audio', 'www.fish.audio'].includes(url.hostname) || url.username || url.password)
            throw new Error();
        const id = url.searchParams.get('modelId') || url.searchParams.get('model_id') || url.pathname.split('/').find(part => /^[a-f\d]{32}$/i.test(part));
        if (/^[a-f\d]{32}$/i.test(id || ''))
            return id.toLowerCase();
    }
    catch { }
    throw new Error('有効なFish Audioの声URLまたは32桁の声IDを入力してください。');
}
export function normalizeVoice(raw) {
    if (!raw || !/^[a-f\d]{32}$/i.test(raw.id || '') || typeof raw.title !== 'string' || !raw.title.trim())
        throw new Error('声の情報を取得できませんでした。');
    const audio = raw.sample_audio || raw.sample?.audio;
    let sample_audio;
    if (audio) {
        try {
            const u = new URL(audio);
            if (u.protocol === 'https:' && (u.hostname === 'fish.audio' || u.hostname.endsWith('.fish.audio')))
                sample_audio = u.href;
        }
        catch { }
    }
    return { id: raw.id.toLowerCase(), title: raw.title.slice(0, 200), languages: Array.isArray(raw.languages) ? raw.languages.filter(l => typeof l === 'string') : [], tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === 'string').slice(0, 12) : [], ...(sample_audio ? { sample_audio } : {}) };
}
