import { validateCloneInput, safeUploadUrl, parseCloneResult } from './clone-utils.mjs';
import { normalizeVoice } from './voices.mjs';
import { inspectWave } from './audio.mjs';
export class Creator {
    constructor(store, bridge) { this.store = store; this.bridge = bridge; }
    public(j) { const { preflight_id, ...v } = j; return v; }
    async save(j) { return this.store.put('jobs', j.id, j); }
    async send(file, i = 0) {
        const slot = await this.bridge.call('get_upload_url', { filename: `voice-sample-${i + 1}.wav` });
        safeUploadUrl(slot.file_url);
        // Workers supports manual/follow only. Never forward private audio to a redirect target.
        const r = await fetch(safeUploadUrl(slot.upload_url), { method: 'PUT', headers: { 'Content-Type': 'audio/wav' }, body: file.bytes, redirect: 'manual', signal: AbortSignal.timeout(60000) });
        if (r.status >= 300 && r.status < 400) {
            await r.body?.cancel();
            throw new Error('音声の送信先が転送を返したため停止しました。声の作成は送信していません。');
        }
        if (!r.ok)
            throw new Error('音声を送信できません。声の作成は送信していません。');
        return slot.file_url;
    }
    async finish(j, raw) { Object.assign(j, parseCloneResult(raw)); delete j.error; await this.save(j); if (j.state === 'created') {
        try {
            j.voice = normalizeVoice(await this.bridge.call('get_voice', { voice_id: j.voice_id }));
            await this.store.put('voices', j.voice_id, j.voice);
        }
        catch {
            j.state = 'created_save_failed';
            j.error = '声は作成済みです。登録を再確認してください。';
        }
        await this.save(j);
    } return this.public(j); }
    async run(j, work) { const lock = await this.store.lock(); try {
        return await work();
    }
    catch (e) {
        j.state = ['creating', 'continuing', 'verifying'].includes(j.state) ? 'unconfirmed' : 'failed';
        j.error = e.message;
        await this.save(j);
        throw e;
    }
    finally {
        await this.store.unlock(lock);
    } }
    async files(ids) { if (!Array.isArray(ids) || !ids.length || ids.length > 5 || new Set(ids).size !== ids.length)
        throw new Error('音声を1〜5個選んでください。'); let duration = 0; for (const id of ids) {
        if (!/^[a-f\d-]{36}$/i.test(id))
            throw new Error('素材を選び直してください。');
        const meta = await this.store.get('prepared', id);
        if (!meta || Date.now() - Date.parse(meta.created_at) > 7 * 86400000)
            throw new Error('素材を読み込み直してください。');
        duration += meta.duration;
    } if (duration > 270)
        throw new Error('合計270秒以内の素材を選んでください。'); const files = []; for (const id of ids) {
        const obj = await this.store.bucket.get(this.store.key('prepared', id));
        if (!obj || obj.size > 26000000)
            throw new Error('素材が見つからないか大きすぎます。');
        files.push({ name: 'voice-sample.wav', bytes: Buffer.from(await obj.arrayBuffer()) });
    } return files; }
    async start(input) {
        const title = validateCloneInput(input);
        const prior = await this.store.get('jobs', input.request_id);
        if (prior)
            return this.public(prior);
        const j = { id: input.request_id, title, state: 'validating', created_at: new Date().toISOString(), visibility: 'private', sample_count: input.files.length, rights_confirmed_at: new Date().toISOString() };
        return this.run(j, async () => {
            const again = await this.store.get('jobs', j.id);
            if (again)
                return this.public(again);
            await this.save(j);
            const duration = input.files.reduce((s, f) => s + inspectWave(f.bytes).duration, 0);
            if (duration < 10 || duration > 270)
                throw new Error('合計10〜270秒の音声を選んでください。');
            j.duration = duration;
            j.state = 'uploading';
            await this.save(j);
            const urls = [];
            for (const [i, f] of input.files.entries())
                urls.push(await this.send(f, i));
            j.state = 'creating';
            await this.save(j);
            return this.finish(j, await this.bridge.call('create_voice_clone', { title, audio_urls: urls, confirm_voice_rights: true, visibility: 'private' }));
        });
    }
    async action(id, action, input = {}) {
        const j = await this.store.get('jobs', id);
        if (!j)
            throw new Error('作成履歴が見つかりません。');
        return this.run(j, async () => {
            if (action === 'recover') {
                if (!j.voice_id)
                    throw new Error('声IDが見つかりません。');
                return this.finish(j, { voice_id: j.voice_id });
            }
            if (action === 'continue') {
                if (input.confirm_warnings !== true)
                    throw new Error('品質の確認内容を確認してください。');
                if (j.state !== 'quality_warning')
                    return this.public(j);
                j.state = 'continuing';
                await this.save(j);
                return this.finish(j, await this.bridge.call('create_voice_clone', { preflight_id: j.preflight_id, proceed_despite_warnings: true, confirm_voice_rights: true, title: j.title, visibility: 'private' }));
            }
            if (!j.preflight_id)
                throw new Error('本人確認の情報がありません。');
            if (!['verification_required', 'unconfirmed', 'needs_attention'].includes(j.state))
                return this.public(j);
            let url;
            if (action === 'verify') {
                validateCloneInput({ request_id: id, title: j.title, rights_confirmed: input.rights_confirmed, files: input.files });
                const f = input.files[0];
                const { duration } = inspectWave(f.bytes);
                if (duration <= 0 || duration > 270)
                    throw new Error('本人確認の録音は270秒以内にしてください。');
                j.state = 'uploading';
                await this.save(j);
                url = await this.send(f);
            }
            j.state = url ? 'verifying' : 'checking';
            await this.save(j);
            return this.finish(j, await this.bridge.call('verify_voice_clone', { preflight_id: j.preflight_id, ...(url ? { recording_url: url } : {}), title: j.title, visibility: 'private' }));
        });
    }
}
