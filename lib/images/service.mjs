import { Store } from '../voice/store.mjs';
import { MODELS, EXECUTION_MODES, TERMINAL, BILLING_URL, UUID, ImageError, fail, fingerprint, normalizeSubmission, normalizeTask, estimate, estimateTask, tokenCost, validateSettings, pool } from './core.mjs';
import { getApiKey, saveApiKey, connectionStatus, validateApiKey } from './credentials.mjs';
import { getAsset, listAssets, readAssetBytes } from './assets.mjs';
import { OpenAIImageProvider, OpenAIProviderError, normalizeResponse } from './provider.mjs';
const now = () => new Date().toISOString();
const safeUsage = u => u && typeof u === 'object' ? u : null;
// Only fixed labels and a numeric status reach the private job history.
function gifRejection(error) {
    if (!(error instanceof OpenAIProviderError))
        return 'GIFのリクエストを完了できませんでした。';
    const descriptions = {
        invalid_api_key: 'OpenAIがスタジオの接続キーを認証できませんでした。',
        insufficient_quota: 'OpenAIのクレジットまたは利用枠を確認してください。',
        billing_hard_limit_reached: 'OpenAIの利用上限に達しています。',
        model_not_found: 'モデルが見つからないか、このプロジェクトでは利用できません。',
        unsupported_parameter: 'OpenAIがGIFの指定項目を受け付けませんでした。',
        invalid_request_error: 'OpenAIがGIFの入力設定を受け付けませんでした。',
        permission_denied: 'このAPIプロジェクトではGIFプレビューまたはモデルの利用権限がありません。',
    };
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : null;
    const explanation = Object.hasOwn(descriptions, error.code) ? descriptions[error.code] : status === 403 ? descriptions.permission_denied : status === 401 ? descriptions.invalid_api_key : 'OpenAIがGIFのリクエストを受け付けませんでした。';
    return explanation + (status ? '（HTTP ' + status + '）' : '');
}
const PENDING = new Set(['unconfirmed', 'running', 'submitting', 'queued', 'deferred', 'cancel_requested']);
const STALE_SUBMISSION_MS = 10 * 60 * 1000;
const jstDate = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(date));
const validCost = value => Number.isFinite(value) && value >= 0 ? value : null;
export function connectionCheckError(error) {
    const status = Number.isInteger(error?.status) ? error.status : 0, code = error?.code;
    if (code === 'provider_connection_error' || !status)
        return new ImageError('サイトのサーバーからOpenAIへ接続できませんでした。キーが無効と確認されたわけではありません。しばらく待って再度接続してください。（通信エラー）', 502);
    if (['insufficient_quota', 'billing_hard_limit_reached'].includes(code))
        return new ImageError('OpenAIのクレジットまたは利用上限により接続確認が拒否されました。公式Billingと利用上限を確認してください。', 400);
    if (status === 403 || ['insufficient_permissions', 'missing_scope', 'permission_denied'].includes(code))
        return new ImageError('OpenAIへのアクセス権限が不足しています。APIキーとプロジェクトの「モデル一覧の読取」権限・アクセス制限を確認してください。（権限エラー）', 400);
    if (status === 401)
        return new ImageError('OpenAIがこのキーでの接続を拒否しました。キーの全文・有効状態と、モデル一覧の読取権限を確認してください。（認証エラー 401）', 400);
    if (status === 429)
        return new ImageError('OpenAIの接続確認が混み合っています。少し待ってからもう一度接続してください。（受付制限 429）', 429);
    if (status >= 500)
        return new ImageError('OpenAI側で接続確認を完了できませんでした。少し待ってからもう一度接続してください。（提供元エラー）', 503);
    return new ImageError('OpenAIから接続確認に使える応答を取得できませんでした。時間を置いて再度接続してください。', 502);
}
// One upload buffer at a time per Worker isolate, across requests/services.
// Generation submissions remain parallel. A rejected upload must not poison it.
let uploadQueue = Promise.resolve();
function queuedUpload(work) { const result = uploadQueue.then(work); uploadQueue = result.then(() => { }, () => { }); return result; }
export function publicJob(j) { return { id: j.id, request_id: j.request_id, prompt: j.task.prompt, model: j.task.model, mode: j.mode, state: j.state, count: 1, created_at: j.created_at, updated_at: j.updated_at, outputs: j.outputs || [], estimated_cost_usd: j.estimated_cost_usd, cost_usd: j.cost_usd ?? null, cost_is_estimate: true, error: j.error || '', retry_at: j.retry_at || null, settings: j.task, provider_id: j.provider_id || null, expires_at: j.expires_at || null, revised_prompt: j.revised_prompt || null, partial_url: j.partial_url || null }; }
export class ImageService {
    constructor(store, env, { providerFactory = key => new OpenAIImageProvider(key) } = {}) { this.store = store; this.env = env; this.providerFactory = providerFactory; }
    async settings() { return await this.store.get('image_settings', 'default') || { concurrency: 3, budget_usd: null }; }
    async jobs() { await this.recoverStale(); return (await this.store.list('image_jobs')).map(publicJob); }
    async usage() {
        const settings = await this.settings(), today = jstDate(Date.now()), month = today.slice(0, 7);
        let today_usd = 0, month_usd = 0, reserved_usd = 0, has_estimates = false;
        if (this.store.db?.prepare) {
            // Aggregate all owner-owned records, independently of the 500-row gallery page.
            const r = await this.store.db.prepare(`WITH jobs AS (
    SELECT json_extract(value,'$.state') AS state,
     date(json_extract(value,'$.created_at'),'+9 hours') AS day,
     CASE WHEN json_type(value,'$.estimated_cost_usd') IN ('integer','real') AND json_extract(value,'$.estimated_cost_usd')>=0 THEN json_extract(value,'$.estimated_cost_usd') ELSE 0 END AS estimate,
     CASE WHEN json_type(value,'$.cost_usd') IN ('integer','real') AND json_extract(value,'$.cost_usd')>=0 THEN json_extract(value,'$.cost_usd') ELSE NULL END AS cost,
     json_extract(value,'$.provider_id') AS provider_id,
     CASE WHEN json_type(value,'$.usage')='object' THEN 1 ELSE 0 END AS has_usage
    FROM voice_records WHERE owner=? AND kind='image_jobs'
   ), amounts AS (
    SELECT day,
     CASE WHEN state IN ('unconfirmed','running','submitting','queued','deferred','cancel_requested') THEN estimate ELSE 0 END AS reserved,
     CASE WHEN state NOT IN ('unconfirmed','running','submitting','queued','deferred','cancel_requested') AND (state='completed' OR cost IS NOT NULL OR has_usage=1 OR (provider_id IS NOT NULL AND provider_id!='')) THEN COALESCE(cost,estimate) ELSE 0 END AS spent
    FROM jobs
   ) SELECT COALESCE(SUM(CASE WHEN day=? THEN spent ELSE 0 END),0) AS today_usd,
    COALESCE(SUM(CASE WHEN substr(day,1,7)=? THEN spent ELSE 0 END),0) AS month_usd,
    COALESCE(SUM(reserved),0) AS reserved_usd FROM amounts`).bind(this.store.owner, today, month).first();
            today_usd = Number(r?.today_usd) || 0;
            month_usd = Number(r?.month_usd) || 0;
            reserved_usd = Number(r?.reserved_usd) || 0;
            has_estimates = today_usd > 0 || month_usd > 0 || reserved_usd > 0;
        }
        else {
            for (const j of await this.store.list('image_jobs')) {
                const date = jstDate(j.created_at), estimate = validCost(j.estimated_cost_usd) ?? 0;
                if (PENDING.has(j.state)) {
                    reserved_usd += estimate;
                    has_estimates ||= estimate > 0;
                    continue;
                }
                if (j.state === 'completed' || validCost(j.cost_usd) !== null || j.usage || j.provider_id) {
                    const amount = validCost(j.cost_usd) ?? estimate;
                    has_estimates ||= amount > 0;
                    if (date === today)
                        today_usd += amount;
                    if (date.startsWith(month))
                        month_usd += amount;
                }
            }
        }
        return { today_usd, month_usd, reserved_usd, estimated: has_estimates, budget_remaining_usd: settings.budget_usd === null ? null : Math.max(0, settings.budget_usd - month_usd - reserved_usd), official_balance: null, billing_url: BILLING_URL, usage_url: 'https://platform.openai.com/usage', scope: 'このスタジオの画像生成を受付日（日本時間）で集計した概算です。受付済みの失敗・取消も費用不明なら概算を残します。公式残高ではありません。', checked_at: now() };
    }
    async status() { await this.recoverStale(); const c = await connectionStatus(this.store, this.env), access = await this.store.get('image_connection', 'models'); return { ...c, models: MODELS.map(m => ({ ...m, availability: access?.ids?.includes(m.id) ? 'listed' : 'unverified' })), settings: await this.settings(), usage: await this.usage(), execution_modes: EXECUTION_MODES, connection_checked_at: access?.checked_at || null, storage_note: '受付済みバックグラウンド生成はOpenAIで継続します。完了画像はこの画面または連携から確認したときに保存します。生成後30日以内に確認してください。' }; }
    async provider() { const key = await getApiKey(this.store, this.env); if (!key)
        fail('OpenAI APIキーを接続してください。', 409); return this.providerFactory(key); }
    async connect(key) {
        key = validateApiKey(key);
        const provider = this.providerFactory(key.trim());
        let ids;
        try {
            ids = await provider.listModels();
        }
        catch (error) {
            throw connectionCheckError(error);
        }
        await saveApiKey(this.store, this.env, key.trim());
        await this.store.put('image_connection', 'models', { ids, checked_at: now() });
        return { configured: true, models_listed: ids.length };
    }
    async saveSettings(input) { const settings = validateSettings(input); await this.store.put('image_settings', 'default', settings); return { settings }; }
    async assets() { return { assets: await listAssets(this.store) }; }
    async validateAssets(task) {
        const refs = [];
        for (const id of task.reference_ids) {
            const a = await getAsset(this.store, id);
            if (!a)
                fail('参照画像が見つかりません。');
            refs.push(a);
        }
        for (const field of ['mask_id', 'markup_id'])
            if (task[field]) {
                const a = await getAsset(this.store, task[field]);
                if (!a || a.mime !== 'image/png' || !a.has_alpha)
                    fail('マスク・描き込みは透過PNGを選んでください。');
                if (a.width !== refs[0].width || a.height !== refs[0].height)
                    fail('マスク・描き込みの寸法を先頭の参照画像に合わせてください。');
                if (field === 'mask_id' && a.bytes >= 4000000)
                    fail('マスクは4MB未満にしてください。');
            }
    }
    async estimate(input) { const mode = input.mode || 'background'; if (!Array.isArray(input.tasks) || input.tasks.length > 20 || !input.tasks.length)
        fail('タスクを追加してください。'); const tasks = input.tasks.map(t => normalizeTask(t, mode)); for (const t of tasks)
        await this.validateAssets(t); return estimate(tasks, mode); }
    async locked(scope, fn) { const lock = await this.store.scopedLock('image:' + scope); try {
        return await fn();
    }
    finally {
        await this.store.scopedUnlock(lock);
    } }
    async putJob(j) { j.updated_at = now(); await this.store.put('image_jobs', j.id, j); return j; }
    async persistRecords(records, { insertOnly = false } = {}) {
        if (this.store.db?.batch && this.store.db?.prepare) {
            const sql = 'INSERT INTO voice_records(owner,kind,id,value,updated) VALUES(?,?,?,?,?)' + (insertOnly ? '' : ' ON CONFLICT(owner,kind,id) DO UPDATE SET value=excluded.value,updated=excluded.updated');
            await this.store.db.batch(records.map(({ kind, id, value }) => this.store.db.prepare(sql).bind(this.store.owner, kind, id, JSON.stringify(value), Date.now())));
        }
        else
            for (const { kind, id, value } of records)
                await this.store.put(kind, id, value);
    }
    async recoverStale() {
        const cutoff = Date.now() - STALE_SUBMISSION_MS;
        let candidates;
        if (this.store.db?.prepare) {
            const r = await this.store.db.prepare("SELECT value FROM voice_records WHERE owner=? AND kind='image_jobs' AND json_extract(value,'$.state')='submitting' AND updated<? LIMIT 100").bind(this.store.owner, cutoff).all();
            candidates = (r.results || []).map(r => JSON.parse(r.value));
        }
        else
            candidates = (await this.store.list('image_jobs')).filter(j => j.state === 'submitting' && Date.parse(j.dispatched_at || j.updated_at || j.created_at) < cutoff);
        for (const candidate of candidates) {
            try {
                await this.locked('job:' + candidate.id, async () => { const j = await this.store.get('image_jobs', candidate.id); if (j?.state === 'submitting' && Date.parse(j.dispatched_at || j.updated_at || j.created_at) < cutoff) {
                    j.state = 'unconfirmed';
                    j.error = '送信処理の結果が未確認です。重複課金を防ぐため自動再送していません。OpenAIの利用履歴を確認してください。';
                    await this.putJob(j);
                } });
            }
            catch { }
        }
    }
    async claimJob(id) {
        return this.locked('job:' + id, async () => { const fresh = await this.store.get('image_jobs', id); if (!fresh || fresh.state !== 'queued' || fresh.provider_id)
            return null; fresh.state = 'submitting'; fresh.dispatched_at = now(); fresh.error = ''; delete fresh.retry_at; return this.putJob(fresh); });
    }
    async settlePool(items, concurrency, work) { const results = await pool(items, concurrency, work); if (results.some(r => r?.error instanceof Error))
        fail('一部の処理状態を保存できませんでした。履歴を確認してください。受付済みの生成は自動再送しません。', 503); return results; }
    async inputAssets(task, provider) {
        const key = await getApiKey(this.store, this.env), keyId = fingerprint(key);
        const prepare = async (id) => {
            if (!id)
                return null;
            const a = await getAsset(this.store, id);
            if (!a)
                fail('入力画像が見つかりません。');
            const mapId = fingerprint([keyId, id]);
            return queuedUpload(async () => {
                // Recheck inside the queue so simultaneous jobs reuse the first upload.
                // Store methods scope this cache by owner; its ID also scopes key and asset.
                const prior = await this.store.get('image_provider_files', mapId);
                if (prior && Date.now() - prior.created < 20 * 86400000)
                    return { ...a, provider_file_id: prior.id };
                const bytes = await readAssetBytes(this.store, id), fileId = await provider.upload(bytes, a.mime, a.name, 'vision');
                await this.store.put('image_provider_files', mapId, { id: fileId, created: Date.now() });
                return { ...a, provider_file_id: fileId };
            });
        };
        const references = [];
        for (const id of task.reference_ids)
            references.push(await prepare(id));
        return { references, mask: await prepare(task.mask_id), markup: await prepare(task.markup_id) };
    }
    async submit(input) {
        const v = normalizeSubmission(input), sig = fingerprint([v.mode, v.tasks, v.max_cost_usd]);
        const provider = await this.provider();
        for (const t of v.tasks)
            await this.validateAssets(t);
        let previous = false;
        const records = await this.locked('accept', async () => {
            const prior = await this.store.get('image_requests', v.request_id);
            if (prior) {
                if (prior.signature !== sig)
                    fail('同じ受付IDで設定を変更できません。');
                previous = true;
                return Promise.all(prior.ids.map(id => this.store.get('image_jobs', id)));
            }
            const allowance = estimate(v.tasks, v.mode).estimated_cost_usd, usage = await this.usage();
            if (v.max_cost_usd !== null && allowance > v.max_cost_usd)
                fail('概算が今回の受付予算を超えています。枚数・品質・予算を調整してください。');
            if (usage.budget_remaining_usd !== null && allowance > usage.budget_remaining_usd)
                fail('実行中の概算を含めると月のアプリ予算を超えます。');
            const jobs = [];
            for (const task of v.tasks)
                for (let index = 0; index < task.count; index++)
                    jobs.push({ id: crypto.randomUUID(), request_id: v.request_id, task: { ...task, count: 1 }, mode: v.mode, state: 'queued', created_at: now(), estimated_cost_usd: estimateTask(task, v.mode), cost_usd: null, outputs: [] });
            // D1 commits the request and every child atomically before any billed request.
            for (const j of jobs)
                j.updated_at = now();
            await this.persistRecords([...jobs.map(j => ({ kind: 'image_jobs', id: j.id, value: j })), { kind: 'image_requests', id: v.request_id, value: { signature: sig, ids: jobs.map(j => j.id), created_at: now() } }], { insertOnly: true });
            return jobs;
        });
        if (previous)
            return { jobs: records.filter(Boolean).map(publicJob), replayed: true };
        const settings = await this.settings();
        if (v.mode === 'batch')
            await this.submitBatches(records, provider);
        else
            await this.settlePool(records, settings.concurrency, j => this.startOne(j, provider));
        return { jobs: (await Promise.all(records.map(j => this.store.get('image_jobs', j.id)))).map(publicJob) };
    }
    async startOne(job, provider) {
        // Claim under the same per-job lock used by cancellation. Never send a stale
        // queued object after another request has already cancelled or started it.
        job = await this.claimJob(job.id);
        if (!job)
            return null;
        let sent = false;
        try {
            const inputAssets = await this.inputAssets(job.task, provider);
            sent = true;
            if (job.mode === 'background') {
                const response = await provider.submitBackground(job.task, inputAssets, { requestId: job.id });
                if (!response.id)
                    throw new Error('Missing response ID');
                await this.locked('job:' + job.id, async () => { const fresh = await this.store.get('image_jobs', job.id); if (!fresh)
                    return; fresh.provider_id = response.id; fresh.expires_at = new Date(Date.now() + 29 * 86400000).toISOString(); if (!TERMINAL.has(fresh.state))
                    fresh.state = 'running'; await this.putJob(fresh); });
                await this.applyResult(job, normalizeResponse(response));
            }
            else {
                const result = await provider.generateDirect(job.task, inputAssets, { requestId: job.id, ...(job.task.partial_images > 0 ? { onPartial: async (partial) => {
                            const bytes = partial.bytes || partial;
                            if (!(bytes instanceof Uint8Array) || bytes.byteLength > 25000000)
                                return;
                            const key = this.store.key('image-partials', job.id);
                            await this.store.bucket.put(key, bytes, { httpMetadata: { contentType: 'image/png' } });
                            await this.locked('job:' + job.id, async () => { const fresh = await this.store.get('image_jobs', job.id); if (fresh && !TERMINAL.has(fresh.state)) {
                                fresh.partial_url = '/api/images/jobs/' + job.id + '/partial';
                                await this.putJob(fresh);
                            } });
                        } } : {}) });
                await this.applyResult(job, { ...result, state: 'completed' });
            }
        }
        catch (error) {
            await this.locked('job:' + job.id, async () => {
                const fresh = await this.store.get('image_jobs', job.id);
                if (!fresh || TERMINAL.has(fresh.state))
                    return;
                if (fresh.provider_id) {
                    fresh.state = 'running';
                    fresh.error = '受付済みです。結果の取得・保存を再試行してください。生成は再送していません。';
                }
                else if (error.status === 429 && !(fresh.task.output_format === 'gif' && ['insufficient_quota', 'billing_hard_limit_reached'].includes(error.code))) {
                    fresh.state = 'deferred';
                    fresh.retry_at = Date.now() + Math.max(30, Number(error.retryAfter) || 60) * 1000;
                    fresh.error = 'APIの受付上限に達しました。待機時間後に「待機分を再開」を押してください。';
                }
                else if (!sent || (error.status >= 400 && error.status < 500)) {
                    fresh.state = 'failed';
                    fresh.error = error instanceof ImageError ? error.message : fresh.task.output_format === 'gif' ? gifRejection(error) : '入力・モデルの利用権限・残高を確認してください。提供元に受け付けられませんでした。';
                }
                else {
                    fresh.state = 'unconfirmed';
                    fresh.error = '送信結果を確認できません。重複課金を防ぐため自動再送していません。OpenAIの利用履歴を確認してください。';
                }
                await this.putJob(fresh);
            });
        }
        return this.store.get('image_jobs', job.id);
    }
    async submitBatches(records, provider) {
        const groups = new Map();
        for (const j of records) {
            const key = j.task.model + ':' + (j.task.reference_ids.length ? 'edit' : 'generate');
            if (!groups.has(key))
                groups.set(key, []);
            groups.get(key).push(j);
        }
        for (const candidates of groups.values()) {
            const jobs = [];
            for (const candidate of candidates) {
                const claimed = await this.claimJob(candidate.id);
                if (claimed)
                    jobs.push(claimed);
            }
            if (!jobs.length)
                continue;
            let sent = false;
            try {
                const entries = [];
                for (const j of jobs)
                    entries.push({ id: j.id, task: j.task, inputAssets: await this.inputAssets(j.task, provider) });
                sent = true;
                const batch = await provider.submitBatch(entries, { requestId: fingerprint(jobs.map(j => j.id)) });
                if (!batch.id)
                    throw new Error('Missing batch ID');
                for (const j of jobs) {
                    j.provider_id = batch.id;
                    j.state = 'running';
                    j.expires_at = new Date(Date.now() + 29 * 86400000).toISOString();
                    j.updated_at = now();
                }
                await this.persistRecords([{ kind: 'image_batches', id: batch.id, value: { id: batch.id, ids: jobs.map(j => j.id), state: batch.status, created_at: now(), input_file_id: batch.input_file_id || null } }, ...jobs.map(j => ({ kind: 'image_jobs', id: j.id, value: j }))]);
            }
            catch (e) {
                for (const j of jobs)
                    await this.locked('job:' + j.id, async () => { const fresh = await this.store.get('image_jobs', j.id); if (!fresh || TERMINAL.has(fresh.state))
                        return; fresh.state = e.status === 429 ? 'deferred' : !sent || (e.status >= 400 && e.status < 500) ? 'failed' : 'unconfirmed'; fresh.retry_at = e.status === 429 ? Date.now() + Math.max(60, Number(e.retryAfter) || 60) * 1000 : null; fresh.error = fresh.state === 'unconfirmed' ? '一括処理の受付結果が未確認です。自動再送していません。' : '一括処理を受け付けられませんでした。利用権限・残高・入力を確認してください。'; await this.putJob(fresh); });
            }
        }
    }
    async applyResult(job, result) {
        return this.locked('job:' + job.id, async () => {
            job = await this.store.get('image_jobs', job.id);
            if (!job)
                return null;
            if (job.state === 'completed' || (TERMINAL.has(job.state) && result.state !== 'completed'))
                return job;
            if (result.state === 'completed') {
                const outputs = [];
                let index = 0;
                for (const output of result.outputs || []) {
                    if (!output.bytes || output.bytes.byteLength > 50000000)
                        fail('出力ファイルが保存上限を超えています。');
                    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' }[output.mime];
                    if (!ext)
                        fail('出力形式を確認できません。');
                    const name = `${job.id}-${index + 1}.${ext}`, key = this.store.key('image-results', name);
                    await this.store.bucket.put(key, output.bytes, { httpMetadata: { contentType: output.mime } });
                    outputs.push({ id: name, url: '/api/images/jobs/' + job.id + '/output/' + index, name, mime: output.mime });
                    index++;
                }
                if (!outputs.length) {
                    job.state = 'failed';
                    job.error = '生成結果に画像がありませんでした。利用履歴を確認してください。';
                }
                else {
                    job.outputs = outputs;
                    job.state = 'completed';
                    job.error = '';
                }
                job.usage = safeUsage(result.usage);
                job.cost_usd = tokenCost(job.usage, job.task.model, job.mode);
                const revised = typeof result.revised_prompt === 'string' ? result.revised_prompt : Array.isArray(result.revised_prompts) ? result.revised_prompts.filter(v => typeof v === 'string').join('\n') : null;
                job.revised_prompt = revised?.slice(0, 40000) || null;
            }
            else if (['failed', 'cancelled'].includes(result.state)) {
                job.state = result.state;
                job.error = result.error ? '提供元で生成を完了できませんでした。内容・設定・利用権限を確認してください。' : '';
                job.usage = safeUsage(result.usage);
                job.cost_usd = tokenCost(job.usage, job.task.model, job.mode);
            }
            else if (result.state && job.state !== 'cancel_requested')
                job.state = 'running';
            await this.putJob(job);
            return job;
        });
    }
    async check(ids) {
        if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => !UUID.test(id)))
            fail('確認するタスクを選んでください。');
        await this.recoverStale();
        const provider = await this.provider(), jobs = (await Promise.all(ids.map(id => this.store.get('image_jobs', id)))).filter(Boolean), batches = new Set();
        await this.settlePool(jobs, 2, async (j) => {
            if (!j.provider_id || TERMINAL.has(j.state))
                return;
            if (j.mode === 'batch') {
                batches.add(j.provider_id);
                return;
            }
            if (j.mode !== 'background')
                return;
            const fresh = await this.store.get('image_jobs', j.id);
            if (!fresh || TERMINAL.has(fresh.state))
                return;
            try {
                const r = await provider.getResponse(fresh.provider_id);
                await this.applyResult(fresh, normalizeResponse(r));
            }
            catch (e) {
                await this.locked('job:' + j.id, async () => { const current = await this.store.get('image_jobs', j.id); if (!current || TERMINAL.has(current.state))
                    return; current.error = e.status === 404 ? 'OpenAIの結果を取得できません。保持期限と接続キーを確認してください。' : '進捗の取得を再試行してください。生成は再送していません。'; await this.putJob(current); });
            }
        });
        for (const id of batches) {
            try {
                await this.checkBatch(id, provider);
            }
            catch {
                const batch = await this.store.get('image_batches', id);
                for (const jid of batch?.ids || [])
                    await this.locked('job:' + jid, async () => { const j = await this.store.get('image_jobs', jid); if (j && !TERMINAL.has(j.state)) {
                        j.error = '一括処理の結果を取得・保存できませんでした。もう一度状態を確認してください。生成は再送していません。';
                        await this.putJob(j);
                    } });
            }
        }
        return { jobs: (await Promise.all(ids.map(id => this.store.get('image_jobs', id)))).filter(Boolean).map(publicJob) };
    }
    async checkBatch(id, provider) {
        return this.locked('batch:' + id, async () => {
            const local = await this.store.get('image_batches', id);
            if (!local || local.imported)
                return;
            const b = await provider.getBatch(id);
            local.state = b.status;
            local.checked_at = now();
            if (['completed', 'failed', 'expired', 'cancelled'].includes(b.status)) {
                const received = new Set();
                const handle = async (entry) => { if (!local.ids.includes(entry.custom_id))
                    return; const j = await this.store.get('image_jobs', entry.custom_id); if (!j)
                    return; received.add(j.id); if (j.state === 'completed')
                    return; await this.applyResult(j, { ...entry, state: entry.status === 'completed' || entry.status === 200 ? 'completed' : 'failed' }); };
                for (const f of [b.output_file_id, b.error_file_id].filter(Boolean))
                    await provider.getFileContent(f, { onEntry: handle });
                for (const jid of local.ids)
                    if (!received.has(jid)) {
                        const j = await this.store.get('image_jobs', jid);
                        if (j && j.state !== 'completed') {
                            j.state = b.status === 'cancelled' ? 'cancelled' : 'failed';
                            j.error = '一括処理でこの画像は完了しませんでした。';
                            await this.putJob(j);
                        }
                    }
                local.imported = true;
            }
            await this.store.put('image_batches', id, local);
        });
    }
    async cancel(ids) {
        if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => !UUID.test(id)))
            fail('取消対象を選んでください。');
        const selection = new Set(ids), batchIds = new Set(), responses = [];
        for (const id of selection) {
            const j = await this.store.get('image_jobs', id);
            if (j && !TERMINAL.has(j.state) && j.mode === 'batch' && j.provider_id)
                batchIds.add(j.provider_id);
        }
        // Preflight all groups before performing any cancellation. A provider Batch
        // cancel applies to the entire group, never just the one selected image.
        const checkGroup = async (id) => { const b = await this.store.get('image_batches', id); if (!b)
            fail('一括処理の登録情報を確認できません。'); for (const jid of b.ids) {
            const j = await this.store.get('image_jobs', jid);
            if (j && !TERMINAL.has(j.state) && !selection.has(jid))
                fail('一括処理はグループ単位で取り消します。同じ一括グループの未完了画像をすべて選択してください。');
        } return b; };
        for (const id of batchIds)
            await checkGroup(id);
        for (const id of selection)
            await this.locked('job:' + id, async () => {
                const j = await this.store.get('image_jobs', id);
                if (!j || TERMINAL.has(j.state))
                    return;
                if (j.state === 'deferred' || j.state === 'queued') {
                    j.state = 'cancelled';
                    await this.putJob(j);
                    return;
                }
                if (j.provider_id && j.mode === 'batch')
                    return;
                if (j.provider_id && j.mode === 'background') {
                    j.state = 'cancel_requested';
                    await this.putJob(j);
                    responses.push(j);
                    return;
                }
                j.error = '入力の準備・送信が始まっているため、この処理は取り消せません。完了後に確認してください。';
                await this.putJob(j);
            });
        const provider = (responses.length || batchIds.size) ? await this.provider() : null;
        for (const j of responses) {
            try {
                const r = await provider.cancelResponse(j.provider_id);
                await this.applyResult(j, normalizeResponse(r));
            }
            catch {
                await this.locked('job:' + j.id, async () => { const fresh = await this.store.get('image_jobs', j.id); if (fresh && !TERMINAL.has(fresh.state)) {
                    fresh.error = '取消の結果を確認できません。状態を更新してください。完了済み分の費用は取り消されません。';
                    await this.putJob(fresh);
                } });
            }
        }
        for (const id of batchIds)
            await this.locked('batch:' + id, async () => {
                const b = await checkGroup(id);
                try {
                    await provider.cancelBatch(id);
                }
                catch {
                    fail('一括処理の取消結果を確認できません。状態を更新してください。', 503);
                }
                for (const jid of b.ids)
                    await this.locked('job:' + jid, async () => { const j = await this.store.get('image_jobs', jid); if (j && !TERMINAL.has(j.state)) {
                        j.state = 'cancel_requested';
                        j.error = 'この一括グループ全体へ取消を要求しました。完了済み分の費用は取り消されません。';
                        await this.putJob(j);
                    } });
            });
        return { jobs: await this.jobs() };
    }
    async resume(ids) {
        if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => !UUID.test(id)))
            fail('再開対象を選んでください。');
        const provider = await this.provider(), jobs = [];
        await this.locked('accept', async () => { for (const id of new Set(ids))
            await this.locked('job:' + id, async () => { const j = await this.store.get('image_jobs', id); if (!j || !['deferred', 'queued'].includes(j.state) || j.provider_id)
                return; if (j.retry_at > Date.now())
                fail('APIの待機時間が終わってから再開してください。'); j.state = 'queued'; await this.putJob(j); jobs.push(j); }); });
        const settings = await this.settings();
        await this.settlePool(jobs.filter(j => j.mode !== 'batch'), settings.concurrency, j => this.startOne(j, provider));
        await this.submitBatches(jobs.filter(j => j.mode === 'batch'), provider);
        return { jobs: await this.jobs() };
    }
}
export function makeImageService(env, owner) { return new ImageService(new Store(env.DB, env.BUCKET, owner), env); }
