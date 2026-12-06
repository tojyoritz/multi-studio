import { createHash } from 'node:crypto';
import { integer, ImageError, fail, UUID, MODELS, EXECUTION_MODES, normalizeTask, normalizeSubmission } from '../../web/engine/image-options.mjs';
export { ImageError, fail, UUID, MODELS, EXECUTION_MODES, normalizeTask, normalizeSubmission };
export const BILLING_URL = 'https://platform.openai.com/settings/organization/billing/overview';
export const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
export function fingerprint(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export function estimateTask(t, mode = 'background') {
    // Application planning allowance, not a provider quote or billing guarantee.
    const [w, h] = t.size === 'auto' ? [1536, 1536] : t.size.split('x').map(Number);
    const render = { auto: .18, low: .04, medium: .10, high: .30, xhigh: .60, max: 1.20 }[t.quality];
    const legacy = t.model === 'gpt-image-1-mini' ? .4 : 1;
    const amount = ((render * (w * h / 1048576) * legacy) + .015 + t.reference_ids.length * .08) * (t.output_format === 'gif' ? (t.frame_count || 9) : 1) + (mode === 'background' ? .02 : 0) + (t.output_format === 'svg' ? .15 : 0);
    return Math.ceil(amount * 10000) / 10000;
}
export function estimate(tasks, mode) { return { estimated_cost_usd: Math.round(tasks.reduce((sum, t) => sum + estimateTask(t, mode) * t.count, 0) * 1e6) / 1e6, note: 'アプリ独自の概算です。入力画像・文字量・出力・会話モデルにより実際の請求額は変動します。請求上限を保証する見積りではありません。' }; }
export function tokenCost(usage, model, mode) {
    const image = usage?.image ?? (mode !== 'background' ? usage : null);
    const detail = image?.input_tokens_details;
    if (!detail || !Number.isFinite(image.output_tokens) || !Number.isFinite(detail.image_tokens) || !Number.isFinite(detail.text_tokens))
        return null;
    const rates = model === 'gpt-image-1-mini' ? [2.5, 2, 8] : model === 'gpt-image-1.5' ? [5, 8, 32] : [5, 8, 30];
    let cost = (detail.text_tokens * rates[0] + detail.image_tokens * rates[1] + image.output_tokens * rates[2]) / 1e6;
    // Responses mainline token cost isn't folded into image token usage.
    if (mode === 'background')
        return null;
    if (mode === 'batch')
        cost /= 2;
    return Math.round(cost * 1e6) / 1e6;
}
export function validateSettings(input) {
    const concurrency = integer(input.concurrency, 1, 5, 3, '同時送信数'), budget = input.budget_usd ?? null;
    if (budget !== null && (!Number.isFinite(budget) || budget <= 0 || budget > 100000))
        fail('月のアプリ予算を確認してください。');
    return { concurrency, budget_usd: budget };
}
export async function pool(items, concurrency, work) { const result = new Array(items.length); let next = 0; await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => { while (next < items.length) {
    const i = next++;
    try {
        result[i] = await work(items[i], i);
    }
    catch (e) {
        result[i] = { error: e };
    }
} })); return result; }
