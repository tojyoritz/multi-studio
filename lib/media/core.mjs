import { MediaError, scalarSchema, allowedInputs, validateInput } from '../../web/engine/video-options.mjs';
export { MediaError, scalarSchema, allowedInputs, validateInput };
export function ratio(amount, baseline) { return Number.isFinite(amount) && Number.isFinite(baseline) && baseline > 0 ? Math.round(amount / baseline * 1000) / 10 : null; }
export function pikaBalance(raw, baseline) { const postpaid = raw?.postpaid?.active === true, cycle = postpaid ? raw.postpaid.cycle : null; const value = postpaid ? cycle?.remaining_micro_usd : raw?.balance_micro_usd; const amount = Number.isSafeInteger(value) ? value / 1e6 : null; const limit = cycle?.limit_micro_usd; const total = postpaid ? (Number.isSafeInteger(limit) && limit > 0 ? limit / 1e6 : null) : baseline; return { amount, unit: 'USD', baseline: Number.isFinite(total) ? total : null, percent: ratio(amount, total), basis: postpaid ? '請求サイクル上限' : '設定した基準残高', shared: true }; }
export function safeOutputs(output) { const assets = output?.media_type === 'image' ? output.images : output?.media_type === 'video' ? [output.video, ...(output.stems || [])] : []; return (assets || []).flatMap(a => { try {
    const u = new URL(a.url);
    if (u.protocol !== 'https:' || u.username || u.password)
        return [];
    return [{ url: u.href, type: a.content_type?.startsWith('audio/') ? 'audio' : output.media_type, label: a.name || a.stem || '結果' }];
}
catch {
    return [];
} }); }
export function allowedMediaUrl(raw) { const u = new URL(raw); if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || !(u.hostname === 'pika.art' || u.hostname.endsWith('.pika.art')))
    throw new MediaError('成果物の配信元を確認できません。Pika側の履歴で確認してください。'); return u; }
export function verifyJobEnvelope(d, expected) { if (!d || typeof d.id !== 'string' || !d.id || d.id.length > 300 || !['queued', 'running', 'completed', 'failed'].includes(d.status) || (expected && d.id !== expected))
    throw new MediaError('提供元の受付結果を確認できません。再送せず履歴を確認してください。'); return d; }
export function verifyQuote(d) { if (!Number.isSafeInteger(d?.micro_usd) || d.micro_usd < 0)
    throw new MediaError('料金を確認できません。生成は実行しません。'); return d; }
