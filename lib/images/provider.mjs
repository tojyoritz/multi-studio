// Server-only OpenAI transport. No retries: a lost POST response can still have
// created a chargeable provider job. Callers own reconciliation and job state.
const API_ORIGIN = 'https://api.openai.com/v1';
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 36 * 1024 * 1024;
const MAX_FILE_TEXT_BYTES = 48 * 1024 * 1024;
const MAX_ASSET_BYTES = 50 * 1024 * 1024;
const MAX_BATCH_INPUT_BYTES = 48 * 1024 * 1024;
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
const FIELDS = ['model', 'prompt', 'size', 'quality', 'background', 'output_format', 'output_compression', 'complexity', 'input_fidelity', 'moderation', 'frame_count', 'frame_duration_ms', 'svg'];
const SAFE_CODES = new Set(['invalid_api_key', 'permission_denied', 'insufficient_quota', 'rate_limit_exceeded', 'model_not_found', 'billing_hard_limit_reached', 'moderation_blocked', 'content_policy_violation', 'server_error', 'invalid_request_error', 'unsupported_parameter', 'image_generation_failed', 'batch_expired', 'request_timeout']);
export class OpenAIProviderError extends Error {
    constructor(code = 'provider_error', { status = 0, retryAfter = null, uncertain = false } = {}) {
        super('画像生成サービスとの処理を完了できませんでした。');
        this.name = 'OpenAIProviderError';
        this.code = code;
        this.status = status;
        this.retryAfter = retryAfter;
        this.uncertain = uncertain;
    }
}
function fail(code, status = 0) { throw new OpenAIProviderError(code, { status }); }
function safeCode(error, fallback = 'provider_error') {
    return SAFE_CODES.has(error?.code) ? error.code : SAFE_CODES.has(error?.type) ? error.type : fallback;
}
function safeId(value, type) {
    const re = type === 'file' ? /^file[-_][A-Za-z0-9_-]{1,180}$/ : new RegExp(`^${type}_[A-Za-z0-9_-]{1,180}$`);
    if (typeof value !== 'string' || !re.test(value))
        fail('invalid_provider_id', 400);
    return value;
}
function clientId(value) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value))
        fail('invalid_request_id', 400);
    return value;
}
function asBytes(value) {
    if (value instanceof Uint8Array)
        return value;
    if (value instanceof ArrayBuffer)
        return new Uint8Array(value);
    if (ArrayBuffer.isView(value))
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    fail('invalid_image_bytes', 400);
}
function assetBytes(asset) {
    const bytes = asBytes(asset?.bytes);
    if (!bytes.byteLength || bytes.byteLength >= MAX_ASSET_BYTES)
        fail('image_size_limit', 400);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime))
        fail('invalid_image_type', 400);
    return bytes;
}
function encode64(bytes) {
    // Avoid spreading an entire file onto the call stack.
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}
function decode64(value) {
    if (typeof value !== 'string' || !value || value.length > Math.ceil(MAX_OUTPUT_BYTES / 3) * 4)
        fail('image_output_limit');
    if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value))
        fail('invalid_image_output');
    const estimate = value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
    if (estimate > MAX_OUTPUT_BYTES)
        fail('image_output_limit');
    try {
        if (typeof Uint8Array.fromBase64 === 'function')
            return Uint8Array.fromBase64(value);
        const binary = atob(value);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++)
            bytes[i] = binary.charCodeAt(i);
        return bytes;
    }
    catch {
        fail('invalid_image_output');
    }
}
function mimeFor(format) {
    if (!MIME[format || 'png'])
        fail('invalid_image_output');
    return MIME[format || 'png'];
}
function assetRef(asset) {
    if (asset?.provider_file_id)
        return { file_id: safeId(asset.provider_file_id, 'file') };
    const bytes = assetBytes(asset);
    // File IDs are preferable. The JSON image reference schema caps data URLs.
    const image_url = `data:${asset.mime};base64,${encode64(bytes)}`;
    if (image_url.length > 20 * 1024 * 1024)
        fail('upload_required', 400);
    return { image_url };
}
function inspectAssets(inputAssets = {}) {
    const references = inputAssets.references || [];
    if (!Array.isArray(references) || references.length > 16)
        fail('invalid_reference_count', 400);
    if ((inputAssets.mask || inputAssets.markup) && !references.length)
        fail('reference_required', 400);
    if (inputAssets.mask && inputAssets.markup)
        fail('mask_markup_conflict', 400);
    return { references, mask: inputAssets.mask || null, markup: inputAssets.markup || null };
}
function imageBody(task) {
    if (!task || typeof task.prompt !== 'string' || !task.prompt.trim() || typeof task.model !== 'string')
        fail('invalid_image_request', 400);
    const body = {};
    for (const field of FIELDS)
        if (task[field] !== undefined && task[field] !== null)
            body[field] = task[field];
    // The application splits requested counts into independent, recoverable jobs.
    body.n = 1;
    return body;
}
function normalizeImageResult(data, fallbackFormat = 'png') {
    const outputs = [];
    let total = 0;
    for (const item of data?.data || []) {
        if (!item?.b64_json)
            continue; // Never fetch provider-supplied URLs.
        const bytes = decode64(item.b64_json);
        total += bytes.byteLength;
        if (total > MAX_OUTPUT_BYTES)
            fail('image_output_limit');
        outputs.push({ bytes, mime: mimeFor(data.output_format || fallbackFormat) });
    }
    if (!outputs.length)
        fail(safeCode(data?.error, 'missing_image_output'));
    return { outputs, usage: data.usage || null, svg_usage: data.svg_usage || null, revised_prompt: data.data?.[0]?.revised_prompt || null };
}
/** Stored background response -> application-neutral state and image bytes. */
export function normalizeResponse(response) {
    const state = { queued: 'queued', in_progress: 'running', completed: 'completed', cancelled: 'cancelled', failed: 'failed', incomplete: 'failed' }[response?.status] || 'unknown';
    const outputs = [];
    const revised_prompts = [];
    const imageUsages = [];
    let imageError;
    let total = 0;
    for (const item of response?.output || []) {
        if (item.type !== 'image_generation_call')
            continue;
        if (item.usage && typeof item.usage === 'object')
            imageUsages.push(item.usage);
        if (item.status === 'failed' || item.error)
            imageError = safeCode(item.error, 'image_generation_failed');
        if (item.result) {
            const bytes = decode64(item.result);
            total += bytes.byteLength;
            if (total > MAX_OUTPUT_BYTES)
                fail('image_output_limit');
            outputs.push({ bytes, mime: mimeFor(item.output_format) });
        }
        if (typeof item.revised_prompt === 'string')
            revised_prompts.push(item.revised_prompt);
    }
    const error = imageError || (state === 'failed' ? safeCode(response.error, 'response_failed') : state === 'completed' && !outputs.length ? 'missing_image_output' : undefined);
    return { state: error ? 'failed' : state, outputs, usage: { image: imageUsages.length === 1 ? imageUsages[0] : null, main: response?.usage || null }, revised_prompts, ...(error ? { error: { code: error } } : {}) };
}
function normalizeBatchEntry(entry) {
    if (!entry || typeof entry.custom_id !== 'string' || entry.custom_id.length > 128)
        fail('invalid_batch_output');
    if (entry.error || !entry.response || entry.response.status_code < 200 || entry.response.status_code >= 300) {
        return { custom_id: entry.custom_id, status: 'failed', outputs: [], usage: null, error: { code: safeCode(entry.error || entry.response?.body?.error), status: entry.response?.status_code || 0 } };
    }
    try {
        return { custom_id: entry.custom_id, status: 'completed', ...normalizeImageResult(entry.response.body) };
    }
    catch (error) {
        if (!(error instanceof OpenAIProviderError))
            throw error;
        return { custom_id: entry.custom_id, status: 'failed', outputs: [], usage: entry.response?.body?.usage || null, error: { code: error.code, status: 0 } };
    }
}
/** For small output files. Large batches should use getFileContent({ onEntry }). */
export function parseBatchOutputs(text) {
    if (typeof text !== 'string' || text.length > MAX_FILE_TEXT_BYTES)
        fail('batch_output_limit');
    const entries = [];
    let total = 0;
    for (const line of text.split(/\r?\n/)) {
        if (!line.trim())
            continue;
        let data;
        try {
            data = JSON.parse(line);
        }
        catch {
            fail('invalid_batch_output');
        }
        const entry = normalizeBatchEntry(data);
        total += entry.outputs.reduce((sum, output) => sum + output.bytes.byteLength, 0);
        if (total > MAX_OUTPUT_BYTES)
            fail('batch_output_limit');
        entries.push(entry);
    }
    return entries;
}
async function readText(response, maxBytes) {
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > maxBytes) {
        await response.body?.cancel();
        fail('provider_response_limit');
    }
    if (!response.body)
        return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let count = 0;
    let text = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            count += value.byteLength;
            if (count > maxBytes) {
                await reader.cancel();
                fail('provider_response_limit');
            }
            text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
    }
    finally {
        reader.releaseLock();
    }
}
function retrySeconds(value) {
    if (!value)
        return null;
    const seconds = /^\d+(\.\d+)?$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
    return Number.isFinite(seconds) ? Math.max(0, Math.min(86400, Math.ceil(seconds))) : null;
}
export class OpenAIImageProvider {
    #apiKey;
    #fetch;
    #origin;
    constructor(apiKey, { fetchImpl = fetch, origin = API_ORIGIN } = {}) {
        if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey))
            fail('missing_api_key', 401);
        // Keep credentials on the official provider. Tests inject fetch, not a URL.
        if (typeof origin !== 'string' || origin.replace(/\/$/, '') !== API_ORIGIN)
            fail('invalid_provider_origin', 400);
        this.#apiKey = apiKey.trim();
        // Workers rejects native fetch when called with the provider as its receiver.
        this.#fetch = (...args) => fetchImpl(...args);
        this.#origin = API_ORIGIN;
    }
    async #request(path, { method = 'GET', body, requestId } = {}) {
        const headers = new Headers({ Authorization: `Bearer ${this.#apiKey}` });
        if (body !== undefined && !(body instanceof FormData))
            headers.set('Content-Type', 'application/json');
        const id = clientId(requestId);
        if (id) {
            headers.set('X-Client-Request-Id', id);
            // This is a correlation aid; the app must not assume POST deduplication.
            headers.set('Idempotency-Key', id);
        }
        let response;
        try {
            // Workers supports manual/follow only. Manual keeps credentials on-origin;
            // every redirect is rejected by the non-2xx check below without following it.
            response = await this.#fetch(`${this.#origin}${path}`, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body), redirect: 'manual' });
        }
        catch {
            throw new OpenAIProviderError('provider_connection_error', { uncertain: method !== 'GET' });
        }
        if (!response.ok) {
            let data;
            try {
                data = JSON.parse(await readText(response, 64 * 1024));
            }
            catch { /* Do not expose upstream text. */ }
            throw new OpenAIProviderError(safeCode(data?.error), { status: response.status, retryAfter: retrySeconds(response.headers.get('retry-after')), uncertain: method !== 'GET' && response.status >= 500 });
        }
        return response;
    }
    async #json(path, options, limit = MAX_JSON_BYTES) {
        const response = await this.#request(path, options);
        let data;
        try {
            data = JSON.parse(await readText(response, limit));
        }
        catch (error) {
            if (error instanceof OpenAIProviderError) {
                if (options?.method === 'POST')
                    error.uncertain = true;
                throw error;
            }
            throw new OpenAIProviderError('invalid_provider_response', { uncertain: options?.method === 'POST' });
        }
        return data;
    }
    async listModels() {
        const result = await this.#json('/models', {}, 2 * 1024 * 1024);
        if (!Array.isArray(result.data))
            fail('invalid_provider_response');
        return [...new Set(result.data.map(model => model?.id).filter(id => typeof id === 'string' && /^(gpt-image-[A-Za-z0-9.-]+|chatgpt-image-latest)$/.test(id)))].sort();
    }
    async upload(bytes, mime, name, purpose = 'vision') {
        if (!['vision', 'batch', 'user_data'].includes(purpose))
            fail('invalid_file_purpose', 400);
        bytes = asBytes(bytes);
        if (!bytes.length || bytes.length >= (purpose === 'batch' ? MAX_BATCH_INPUT_BYTES : MAX_ASSET_BYTES))
            fail('image_size_limit', 400);
        if (purpose === 'vision' && !['image/png', 'image/jpeg', 'image/webp'].includes(mime))
            fail('invalid_image_type', 400);
        const filename = typeof name === 'string' ? name.replace(/[^\p{L}\p{N}_.-]/gu, '_').slice(0, 120) : 'upload';
        const form = new FormData();
        form.set('purpose', purpose);
        form.set('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), filename || 'upload');
        const result = await this.#json('/files', { method: 'POST', body: form }, 512 * 1024);
        return safeId(result.id, 'file');
    }
    async submitBackground(task, inputAssets = {}, { requestId } = {}) {
        const assets = inspectAssets(inputAssets);
        if (assets.markup)
            fail('markup_requires_images_api', 400);
        if (Number(task?.partial_images) > 0)
            fail('partial_requires_direct', 400);
        const base = imageBody(task);
        const tool = { type: 'image_generation', action: assets.references.length ? 'edit' : 'generate' };
        for (const [key, value] of Object.entries(base))
            if (!['prompt', 'n'].includes(key))
                tool[key] = value;
        if (assets.mask)
            tool.input_image_mask = assetRef(assets.mask);
        const content = [{ type: 'input_text', text: task.prompt }];
        for (const reference of assets.references)
            content.push({ type: 'input_image', ...assetRef(reference) });
        return this.#json('/responses', { method: 'POST', requestId, body: {
                model: 'gpt-5.4-mini', background: true, store: true,
                input: [{ role: 'user', content }], tools: [tool],
                tool_choice: { type: 'image_generation' }, max_tool_calls: 1,
                instructions: 'Generate or edit exactly one image using the supplied image-generation settings. Preserve the user’s requested details. Do not invoke additional tools.',
            } });
    }
    async getResponse(id) { return this.#json(`/responses/${safeId(id, 'resp')}`); }
    async cancelResponse(id) { return this.#json(`/responses/${safeId(id, 'resp')}/cancel`, { method: 'POST' }); }
    async generateDirect(task, inputAssets = {}, { requestId, onPartial } = {}) {
        const assets = inspectAssets(inputAssets);
        const body = imageBody(task);
        const streaming = typeof onPartial === 'function' || Number(task.partial_images) > 0;
        if (streaming && ['gif', 'svg'].includes(body.output_format))
            fail('format_stream_conflict', 400);
        if (streaming) {
            body.stream = true;
            body.partial_images = Number(task.partial_images) || 0;
        }
        const path = assets.references.length ? '/images/edits' : '/images/generations';
        let payload = body;
        if (assets.references.length) {
            const all = [...assets.references, assets.mask, assets.markup].filter(Boolean);
            if (all.every(asset => asset.provider_file_id)) {
                body.images = assets.references.map(assetRef);
                if (assets.mask)
                    body.mask = assetRef(assets.mask);
                if (assets.markup)
                    body.markup = assetRef(assets.markup);
            }
            else if (all.every(asset => asset.bytes && !asset.provider_file_id)) {
                // Byte-only callers can use multipart without an extra Files request.
                const form = new FormData();
                for (const [key, value] of Object.entries(body))
                    form.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
                for (const [i, asset] of assets.references.entries())
                    form.append('image[]', new Blob([assetBytes(asset)], { type: asset.mime }), `reference-${i}.${asset.mime === 'image/jpeg' ? 'jpg' : asset.mime.split('/')[1]}`);
                if (assets.mask)
                    form.set('mask', new Blob([assetBytes(assets.mask)], { type: assets.mask.mime }), 'mask.png');
                if (assets.markup)
                    form.set('markup', new Blob([assetBytes(assets.markup)], { type: assets.markup.mime }), 'markup.png');
                payload = form;
            }
            else {
                body.images = assets.references.map(assetRef);
                if (assets.mask)
                    body.mask = assetRef(assets.mask);
                if (assets.markup)
                    body.markup = assetRef(assets.markup);
            }
        }
        if (!streaming)
            return normalizeImageResult(await this.#json(path, { method: 'POST', body: payload, requestId }), task.output_format);
        const response = await this.#request(path, { method: 'POST', body: payload, requestId });
        return this.#readImageStream(response, task.output_format, onPartial);
    }
    async #readImageStream(response, format, onPartial) {
        if (!response.body)
            fail('missing_image_output');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let result;
        const event = async (frame) => {
            const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!data || data === '[DONE]')
                return;
            let parsed;
            try {
                parsed = JSON.parse(data);
            }
            catch {
                fail('invalid_provider_response');
            }
            if (parsed.type === 'error' || parsed.error)
                fail(safeCode(parsed.error || parsed));
            if (parsed.type?.endsWith('.partial_image') && typeof onPartial === 'function') {
                await onPartial({ bytes: decode64(parsed.b64_json), mime: mimeFor(parsed.output_format || format), index: parsed.partial_image_index ?? null });
            }
            if (parsed.type?.endsWith('.completed') && parsed.b64_json) {
                result = normalizeImageResult({ ...parsed, data: [{ b64_json: parsed.b64_json }] }, format);
            }
        };
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                buffer += decoder.decode(value, { stream: true });
                let match;
                while ((match = /\r?\n\r?\n/.exec(buffer))) {
                    if (match.index > MAX_JSON_BYTES)
                        fail('provider_response_limit');
                    const frame = buffer.slice(0, match.index);
                    buffer = buffer.slice(match.index + match[0].length);
                    await event(frame);
                }
                if (buffer.length > MAX_JSON_BYTES)
                    fail('provider_response_limit');
            }
            buffer += decoder.decode();
            if (buffer.trim())
                await event(buffer);
        }
        catch (error) {
            await reader.cancel().catch(() => { });
            if (error instanceof OpenAIProviderError)
                throw error;
            throw new OpenAIProviderError('provider_connection_error', { uncertain: true });
        }
        finally {
            reader.releaseLock();
        }
        if (!result)
            fail('missing_image_output');
        return result;
    }
    async submitBatch(jobs, { requestId } = {}) {
        if (!Array.isArray(jobs) || !jobs.length || jobs.length > 100)
            fail('invalid_batch_size', 400);
        const lines = [];
        const ids = new Set();
        let model;
        let endpoint;
        for (const job of jobs) {
            const id = clientId(job.id);
            if (!id || ids.has(id))
                fail('invalid_batch_job_id', 400);
            ids.add(id);
            const assets = inspectAssets(job.inputAssets);
            const body = imageBody(job.task);
            if (!/^gpt-image-2(?:-2026-04-21|\.5-(?:sunburst|flare)(?:-2026-09-08)?)?$/.test(body.model))
                fail('batch_model_unsupported', 400);
            if (Number(job.task.partial_images) > 0)
                fail('batch_stream_unsupported', 400);
            const path = assets.references.length ? '/v1/images/edits' : '/v1/images/generations';
            if (model && (model !== body.model || endpoint !== path))
                fail('batch_group_mismatch', 400);
            model = body.model;
            endpoint = path;
            if (assets.references.length)
                body.images = assets.references.map(assetRef);
            if (assets.mask)
                body.mask = assetRef(assets.mask);
            if (assets.markup)
                body.markup = assetRef(assets.markup);
            lines.push(JSON.stringify({ custom_id: id, method: 'POST', url: path, body }));
        }
        const data = new TextEncoder().encode(lines.join('\n') + '\n');
        if (data.byteLength >= MAX_BATCH_INPUT_BYTES)
            fail('batch_input_limit', 400);
        const input_file_id = await this.upload(data, 'application/jsonl', 'multistudio-images.jsonl', 'batch');
        return this.#json('/batches', { method: 'POST', requestId, body: { input_file_id, endpoint, completion_window: '24h', output_expires_after: { anchor: 'created_at', seconds: 2592000 } } }, 2 * 1024 * 1024);
    }
    async getBatch(id) { return this.#json(`/batches/${safeId(id, 'batch')}`, {}, 2 * 1024 * 1024); }
    async cancelBatch(id) { return this.#json(`/batches/${safeId(id, 'batch')}/cancel`, { method: 'POST' }, 2 * 1024 * 1024); }
    async getFileContent(id, { onEntry } = {}) {
        const response = await this.#request(`/files/${safeId(id, 'file')}/content`);
        if (typeof onEntry !== 'function')
            return readText(response, MAX_FILE_TEXT_BYTES);
        if (!response.body)
            return { processed: 0 };
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let processed = 0;
        const line = async (value) => {
            if (!value.trim())
                return;
            let entry;
            try {
                entry = JSON.parse(value);
            }
            catch {
                fail('invalid_batch_output');
            }
            await onEntry(normalizeBatchEntry(entry));
            processed++;
        };
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                buffer += decoder.decode(value, { stream: true });
                let newline;
                while ((newline = buffer.indexOf('\n')) !== -1) {
                    if (newline > MAX_JSON_BYTES)
                        fail('provider_response_limit');
                    const next = buffer.slice(0, newline);
                    buffer = buffer.slice(newline + 1);
                    await line(next);
                }
                if (buffer.length > MAX_JSON_BYTES)
                    fail('provider_response_limit');
            }
            buffer += decoder.decode();
            if (buffer.trim())
                await line(buffer);
            return { processed };
        }
        catch (error) {
            await reader.cancel().catch(() => { });
            throw error;
        }
        finally {
            reader.releaseLock();
        }
    }
}
