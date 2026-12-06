// Shared server-side operations for the browser API and owner-authenticated MCP.
import { presets as models } from '../../web/engine/presets.mjs';
import { agnesModel, agnesStatus, agnesCooldown, agnesQuote, agnesGenerate, agnesCheck, agnesOutputUrl } from './agnes.mjs';
import { MediaError, pikaBalance, ratio, allowedInputs, validateInput, safeOutputs, allowedMediaUrl, verifyJobEnvelope, verifyQuote } from './core.mjs';
export const MEDIA_MODELS = [...models, agnesModel];
export const VIDEO_MODELS = MEDIA_MODELS.filter(m => m.type === 'video');
export const MEDIA_UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const root = 'https://api.dev.pika.art';
async function call(env, path, body, key) {
    const r = await fetch(root + path, { method: body ? 'POST' : 'GET', headers: { 'X-API-Key': env.PIKA_API_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual', signal: AbortSignal.timeout(45000) });
    // A non-success response is never accepted as a job, even if its body has an id.
    if (!r.ok)
        throw new MediaError(`Pika APIを確認できません（HTTP ${r.status}）。アカウント・残高・利用権限を確認してください。`);
    return r.json();
}
export function publicJob(j) {
    let blocked = false;
    const outputs = (j.outputs || []).flatMap((o, n) => { try {
        (j.provider === 'agnes' ? agnesOutputUrl : allowedMediaUrl)(o.url);
        return [{ type: o.type, label: o.label, url: `/api/media/jobs/${j.id}/output/${n}` }];
    }
    catch {
        blocked = true;
        return [];
    } });
    return { provider: j.provider || 'pika', progress: j.progress ?? null, id: j.id, model: j.model, model_name: j.model_name, type: j.type, prompt: j.prompt, state: j.state, created_at: j.created_at, outputs, charge: j.charge ?? null, billing_state: j.billing_state || 'pending', error: j.error || (blocked ? '生成済みですが配信元の確認が必要です。提供元の履歴で確認してください。' : ''), provider_id: j.provider_id || null };
}
export async function mediaStatus(store, env) {
    const base = await store.get('media_settings', 'baselines') || {};
    let pika = { amount: null, unit: 'USD', baseline: base.pika ?? null, percent: null, basis: '設定した基準残高', shared: true }, error = '';
    if (env.PIKA_API_KEY) {
        try {
            pika = pikaBalance(await call(env, '/billing/balance'), base.pika);
            pika.checked_at = new Date().toISOString();
        }
        catch (e) {
            error = e instanceof MediaError ? e.message : 'Pika残高を取得できません。';
        }
    }
    const fish = await store.get('account', 'balance'), checked = await store.get('account', 'checked');
    const fishAmount = fish ? Number(fish.package_balance) + Number(fish.package_extra_balance) : null;
    return { models: MEDIA_MODELS.map(m => ({ ...m, schema: { properties: allowedInputs(m.schema), required: m.schema.required } })), providers: { agnes: agnesStatus(env, await agnesCooldown(store)), pika: { name: 'Pika API', configured: !!env.PIKA_API_KEY, ...pika, error }, fish: { name: 'Fish Audio', amount: Number.isFinite(fishAmount) ? fishAmount : null, unit: 'credits', baseline: base.fish ?? null, percent: ratio(fishAmount, base.fish), basis: '設定した基準残高', shared: true, checked_at: checked ? new Date(checked).toISOString() : null } }, voice_models: ['Drama 3', 'S2.1 Pro'] };
}
export async function mediaQuote(store, env, i) {
    const m = MEDIA_MODELS.find(m => m.id === i.model);
    if (!m)
        throw new MediaError('モデルを選んでください。');
    const data = validateInput(m, i.input);
    if (m.provider === 'agnes')
        return agnesQuote(store, env, data);
    if (!env.PIKA_API_KEY)
        throw new MediaError('Pika APIキーの接続待ちです。生成は実行されません。');
    const q = await call(env, `/catalog/apis/${m.id}/quote`, data);
    verifyQuote(q);
    const quote = { id: crypto.randomUUID(), model: m.id, provider: 'pika', input: data, cost: q.micro_usd, expires: Date.now() + 300000 };
    await store.put('media_quotes', quote.id, quote);
    return { id: quote.id, provider: 'pika', cost_usd: q.micro_usd / 1e6, expires: quote.expires };
}
function matchingPrior(prior, i) { if (prior.quote_id !== i.quote_id)
    throw new MediaError('このリクエストIDは別の確認内容に使用済みです。履歴を確認してください。'); return prior; }
export async function mediaGenerate(store, env, i) {
    if (!MEDIA_UUID.test(i.request_id || '') || !MEDIA_UUID.test(i.quote_id || '') || !Number.isSafeInteger(i.max_micro_usd) || i.max_micro_usd < 0)
        throw new MediaError('料金を確認し直してください。');
    const prior = await store.get('media_jobs', i.request_id);
    if (prior)
        return matchingPrior(prior, i);
    const selectedQuote = await store.get('media_quotes', i.quote_id);
    if (selectedQuote?.provider === 'agnes')
        return agnesGenerate(store, env, i);
    if (!env.PIKA_API_KEY)
        throw new MediaError('APIキーの接続待ちです。');
    const lock = await store.lock();
    let job;
    try {
        const again = await store.get('media_jobs', i.request_id);
        if (again)
            return matchingPrior(again, i);
        const q = await store.get('media_quotes', i.quote_id);
        if (!q || q.expires <= Date.now() || i.max_micro_usd !== q.cost)
            throw new MediaError('料金の確認期限が切れたか承認額が一致しません。');
        if (q.consumed)
            throw new MediaError('この確認は使用済みです。履歴を確認してください。');
        const m = models.find(m => m.id === q.model);
        if (!m)
            throw new MediaError('モデルを確認してください。');
        const fresh = await call(env, `/catalog/apis/${m.id}/quote`, q.input);
        verifyQuote(fresh);
        if (fresh.micro_usd > q.cost)
            throw new MediaError('料金が変わりました。見積りを取り直してください。');
        const balance = await call(env, '/billing/balance');
        const available = balance.postpaid?.active ? balance.postpaid.cycle?.remaining_micro_usd : balance.balance_micro_usd;
        if (!Number.isSafeInteger(available) || available < fresh.micro_usd)
            throw new MediaError('利用可能残高を確認できないか不足しています。自動購入はしません。');
        q.consumed = i.request_id;
        await store.put('media_quotes', q.id, q);
        job = { id: i.request_id, quote_id: q.id, provider: 'pika', model: m.id, model_name: m.name, type: m.type, prompt: q.input.prompt, state: 'submitting', created_at: new Date().toISOString() };
        await store.put('media_jobs', job.id, job);
        const d = await call(env, '/v1/media/' + m.id, q.input, job.id);
        verifyJobEnvelope(d);
        job.provider_id = d.id;
        job.state = d.status;
        job.outputs = safeOutputs(d.output);
        if (d.error)
            job.error = '提供元で生成を完了できませんでした。課金状態は提供元の履歴で確認してください。';
        await store.put('media_jobs', job.id, job);
        return job;
    }
    catch (e) {
        if (job) {
            job.state = 'unconfirmed';
            job.error = '送信結果未確認です。再送せずPikaの履歴を確認してください。';
            await store.put('media_jobs', job.id, job);
        }
        throw e;
    }
    finally {
        await store.unlock(lock);
    }
}
export async function mediaCheck(store, env, id) {
    const j = await store.get('media_jobs', id);
    if (!j)
        throw new MediaError('結果が見つかりません。');
    if (j.provider === 'agnes' && j.provider_id)
        return agnesCheck(store, env, j);
    if (j.provider_id && env.PIKA_API_KEY) {
        const d = await call(env, '/v1/media/jobs/' + encodeURIComponent(j.provider_id));
        verifyJobEnvelope(d, j.provider_id);
        j.state = d.status;
        j.outputs = safeOutputs(d.output);
        j.billing_state = d.billing?.state || 'pending';
        if (d.billing?.state === 'settled' && Number.isSafeInteger(d.billing.charge_micro_usd) && d.billing.charge_micro_usd >= 0)
            j.charge = d.billing.charge_micro_usd / 1e6;
        if (d.error)
            j.error = '生成に失敗しました。Pika側の履歴を確認してください。';
        await store.put('media_jobs', j.id, j);
    }
    return j;
}
