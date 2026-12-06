import { MediaError } from './core.mjs';
// Server-only Agnes adapter. No paid model fallback, automatic purchase or POST retry.
export const agnesModel = { id: 'agnes-video-2.5-flash', name: 'Agnes Video 2.5 Flash', provider: 'agnes', type: 'video', schema: { required: ['prompt'], properties: { mode: { type: 'string', enum: ['text', 'reference'], default: 'text' }, refs: { type: 'string', maxLength: 12000, default: '' }, prompt: { type: 'string', maxLength: 8000 }, seconds: { type: 'string', enum: ['4', '5', '6', '7', '8', '9', '10', '11', '12'], default: '5' }, size: { type: 'string', enum: ['720P'], default: '720P' }, aspect_ratio: { type: 'string', enum: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], default: '16:9' } } } };
export function trialEnabled(env, now = Date.now()) { const until = Date.parse(env.AGNES_FLASH_PRICE_RECHECK_AT || ''); return env.AGNES_FLASH_TRIAL_ENABLED === 'true' && Number.isFinite(until) && until > now; }
export function agnesStatus(env, cooldown = 0) { return { retry_at: cooldown > Date.now() ? cooldown : null, name: 'Agnes AI', configured: !!env.AGNES_API_KEY, trial_free: trialEnabled(env), amount: null, unit: 'USD', baseline: null, percent: null, shared: true, error: !env.AGNES_API_KEY ? 'APIキー接続待ち' : !trialEnabled(env) ? '無料試用の確認待ち。生成は停止しています。' : '無料枠の残量・上限・残率を取得できません。無制限を意味しません。' }; }
export function requireTrial(env) { if (!env.AGNES_API_KEY)
    throw new MediaError('Agnes APIキーの接続待ちです。'); if (!trialEnabled(env))
    throw new MediaError('無料試用の確認期限が切れたか未確認です。有料生成は実行しません。'); }
export async function agnesCall(env, path, body) { const r = await fetch('https://apihub.agnes-ai.com' + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${env.AGNES_API_KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(45000) }); if (!r.ok) {
    let detail = '';
    try {
        const body = await r.json();
        detail = JSON.stringify(body).slice(0, 12000);
    }
    catch { }
    const category = /insufficient|quota.{0,30}(exceed|exhaust|limit)|balance|credit/i.test(detail) ? 'quota' : /rate.?limit|too many|rpm|concurren/i.test(detail) ? 'rate_limit' : /unauthori|invalid.{0,15}key|authentication/i.test(detail) ? 'authentication' : 'unknown';
    const rawRetry = r.headers.get('retry-after');
    const retrySeconds = rawRetry && /^\d+$/.test(rawRetry) && Number(rawRetry) <= 86400 ? Number(rawRetry) : null;
    const reason = { quota: '残高・利用枠の制限が返されました。', rate_limit: 'リクエスト頻度・同時実行の制限が返されました。', authentication: 'API認証を確認してください。', unknown: '提供元から受付を確認できません。' }[category];
    const error = new MediaError(`Agnes API HTTP ${r.status}：${reason}${retrySeconds !== null ? ' 再確認まで ' + retrySeconds + ' 秒。' : ''} 自動再送・有料切替はしません。`);
    error.providerStatus = r.status;
    error.providerCategory = category;
    error.retryAfterSeconds = retrySeconds;
    error.definitelyRejected = [400, 401, 402, 403, 404, 422, 429].includes(r.status);
    throw error;
} return r.json(); }
export function agnesState(d) { const states = { pending: 'queued', queued: 'queued', in_progress: 'running', processing: 'running', running: 'running', completed: 'completed', failed: 'failed' }; if (!d || !Object.hasOwn(states, d.status))
    throw new MediaError('Agnesの状態を確認できません。'); return states[d.status]; }
export function agnesOutputUrl(raw) { const u = new URL(raw); if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || !(u.hostname === 'agnes-ai.com' || u.hostname.endsWith('.agnes-ai.com')))
    throw new MediaError('生成済みですが成果物の配信元確認が必要です。Agnes側の履歴を確認してください。'); return u; }
export function agnesOutputs(d) { if (d.status !== 'completed' || typeof d.url !== 'string')
    return []; return [{ url: d.url, type: 'video', label: '動画' }]; }
export async function agnesQuote(store, env, data) { requireTrial(env); await requireCooldown(store); data = agnesInput(data); const q = { id: crypto.randomUUID(), model: agnesModel.id, provider: 'agnes', input: data, cost: 0, expires: Math.min(Date.now() + 300000, Date.parse(env.AGNES_FLASH_PRICE_RECHECK_AT)) }; await store.put('media_quotes', q.id, q); return { id: q.id, provider: 'agnes', trial: true, cost_usd: 0, expires: q.expires }; }
export async function agnesGenerate(store, env, i) { requireTrial(env); await requireCooldown(store); const lock = await store.lock(); let job; try {
    const prior = await store.get('media_jobs', i.request_id);
    if (prior) {
        if (prior.quote_id !== i.quote_id)
            throw new MediaError('このリクエストIDは別の確認内容に使用済みです。');
        return prior;
    }
    const q = await store.get('media_quotes', i.quote_id);
    if (!q || q.model !== agnesModel.id || q.expires < Date.now() || q.cost !== 0 || i.max_micro_usd !== 0)
        throw new MediaError('無料試用の確認をやり直してください。');
    if (q.consumed)
        throw new MediaError('この確認は使用済みです。履歴を確認してください。');
    q.consumed = i.request_id;
    await store.put('media_quotes', q.id, q);
    job = { id: i.request_id, quote_id: q.id, provider: 'agnes', model: agnesModel.id, model_name: agnesModel.name, type: 'video', prompt: q.input.prompt, state: 'submitting', created_at: new Date().toISOString(), charge: null };
    await store.put('media_jobs', job.id, job);
    const d = await agnesCall(env, '/v1/videos', { ...q.input, model: agnesModel.id, mode: q.input.mode || 'text', size: '720P', seconds: q.input.seconds || '5', n: 1 });
    if (typeof d.video_id !== 'string' || !d.video_id || d.video_id.length > 300)
        throw new MediaError('Agnesの受付IDを確認できません。');
    job.provider_id = d.video_id;
    job.task_id = typeof d.id === 'string' ? d.id : null;
    job.state = d.status ? agnesState(d) : 'queued';
    job.outputs = agnesOutputs(d);
    await store.put('media_jobs', job.id, job);
    return job;
}
catch (e) {
    if (job) {
        job.state = e.definitelyRejected ? 'failed' : 'unconfirmed';
        job.error = e.definitelyRejected ? e.message : '送信結果未確認です。自動再送せずAgnes側の履歴を確認してください。';
        if (e.retryAfterSeconds !== null && e.retryAfterSeconds !== undefined)
            await store.put('media_settings', 'agnes_retry_at', Date.now() + e.retryAfterSeconds * 1000);
        if (e.providerStatus)
            job.provider_error = { status: e.providerStatus, category: e.providerCategory, retry_after_seconds: e.retryAfterSeconds };
        await store.put('media_jobs', job.id, job);
    }
    throw e;
}
finally {
    await store.unlock(lock);
} }
export async function agnesCheck(store, env, j) { if (!env.AGNES_API_KEY)
    throw new MediaError('Agnes APIキーの接続待ちです。'); const d = await agnesCall(env, '/agnesapi?video_id=' + encodeURIComponent(j.provider_id) + '&model_name=' + agnesModel.id); if (j.task_id && d.id && d.id !== j.task_id)
    throw new MediaError('AgnesのタスクIDが一致しません。'); j.state = agnesState(d); j.progress = typeof d.progress === 'number' ? Math.min(100, Math.max(0, d.progress)) : null; j.outputs = agnesOutputs(d); if (d.error || j.state === 'failed')
    j.error = 'Agnes側で生成に失敗しました。利用履歴を確認してください。'; await store.put('media_jobs', j.id, j); return j; }
async function requireCooldown(store) { const until = await agnesCooldown(store); if (until > Date.now())
    throw new MediaError('Agnesの待機時間中です。' + new Date(until).toISOString() + ' 以降に再確認してください。'); }
export async function agnesCooldown(store) { const saved = await store.get('media_settings', 'agnes_retry_at'); if (saved)
    return saved; if (!store.list)
    return 0; const jobs = await store.list('media_jobs'); return Math.max(0, ...jobs.filter(j => j.provider === 'agnes' && j.provider_error?.retry_after_seconds != null).map(j => Date.parse(j.created_at) + j.provider_error.retry_after_seconds * 1000 + 45000)); }
export function agnesInput(input) { const { refs: referenceText = '', ...data } = input; const refs = referenceText.split(/\r?\n/).map(s => s.trim()).filter(Boolean); if (refs.length > 5)
    throw new MediaError('参照画像は5枚以内にしてください。'); for (const raw of refs) {
    let u;
    try {
        u = new URL(raw);
    }
    catch {
        throw new MediaError('参照画像はHTTPS URLで指定してください。');
    }
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') || !u.hostname.includes('.') || /^[\d.]+$/.test(u.hostname) || u.hostname.includes(':') || /(^|\.)(localhost|local|internal|test|invalid)$/.test(u.hostname))
        throw new MediaError('公開到達可能なHTTPS画像URLのみ対応しています。');
} const mode = data.mode || 'text'; if (mode === 'reference' && !refs.length)
    throw new MediaError('参照画像URLを1枚以上入力してください。'); if (mode === 'text' && refs.length)
    throw new MediaError('画像を使う場合はreferenceモードを選んでください。'); if (!['text', 'reference'].includes(mode))
    throw new MediaError('対応していない生成モードです。'); return { ...data, mode, ...(refs.length ? { images: refs } : {}) }; }
