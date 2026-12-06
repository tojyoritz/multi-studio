export class ImageError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}
export const fail = (message, status = 400) => { throw new ImageError(message, status); };
export const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const modern = (id, name, batch = false) => ({ id, name, quality: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], sizes: ['auto', '1024x1024', '1536x1024', '1024x1536', '2048x2048', '2048x1152', '3840x2160'], custom_size: true, formats: ['png', 'jpeg', 'webp', 'gif', 'svg'], batch, background: true, complexity: true, input_fidelity: [], max_references: 16, gif_sizes: ['512x512'] });
export const MODELS = [modern('gpt-image-2.6-flare', 'GPT Image 2.6 Flare'), modern('gpt-image-2.6-sunburst', 'GPT Image 2.6 Sunburst'), modern('gpt-image-2.5-flare', 'GPT Image 2.5 Flare', true), modern('gpt-image-2.5-sunburst', 'GPT Image 2.5 Sunburst', true), { ...modern('gpt-image-2', 'GPT Image 2'), quality: ['auto', 'low', 'medium', 'high'], formats: ['png', 'jpeg', 'webp'], complexity: false }, { ...modern('gpt-image-1.5', 'GPT Image 1.5'), quality: ['auto', 'low', 'medium', 'high'], sizes: ['auto', '1024x1024', '1536x1024', '1024x1536'], custom_size: false, formats: ['png', 'jpeg', 'webp'], complexity: false, input_fidelity: ['low', 'high'] }, { ...modern('gpt-image-1-mini', 'GPT Image 1 Mini'), quality: ['auto', 'low', 'medium', 'high'], sizes: ['auto', '1024x1024', '1536x1024', '1024x1536'], custom_size: false, formats: ['png', 'jpeg', 'webp'], complexity: false, input_fidelity: ['low'] }];
export const EXECUTION_MODES = [{ id: 'background', label: '通常・クラウド継続', description: '1枚ずつOpenAIへ受付。受付済みの生成は画面を閉じても継続します。完了画像は次回の確認時に保存されます。' }, { id: 'batch', label: '一括・24時間枠', description: 'GPT Image 2.5のタスクをまとめて受付。実行の並列数はOpenAIが管理します。' }, { id: 'direct', label: '直接編集・途中表示', description: '描き込み指示や途中画像を使う直接接続。完了まで画面を開いたままにしてください。' }];
function choose(v, values, defaultValue, label) { v = v ?? defaultValue; if (!values.includes(v))
    fail(label + 'を選び直してください。'); return v; }
export function integer(v, min, max, defaultValue, label) { v = v ?? defaultValue; if (!Number.isInteger(v) || v < min || v > max)
    fail(label + 'の範囲を確認してください。'); return v; }
export function normalizeTask(input, mode = 'background') {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        fail('生成設定を確認してください。');
    const allowed = new Set(['prompt', 'model', 'count', 'size', 'quality', 'background', 'output_format', 'output_compression', 'complexity', 'reference_ids', 'mask_id', 'markup_id', 'moderation', 'input_fidelity', 'frame_count', 'frame_duration_ms', 'partial_images', 'svg']);
    if (Object.keys(input).some(k => !allowed.has(k)))
        fail('未対応の設定項目があります。');
    const m = MODELS.find(m => m.id === input.model);
    if (!m)
        fail('対応モデルを選んでください。');
    if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 32000)
        fail('プロンプトは1〜32,000文字で入力してください。');
    if (!EXECUTION_MODES.some(m => m.id === mode))
        fail('実行方式を選んでください。');
    if (mode === 'batch' && !m.batch)
        fail('このモデルの一括処理は未対応です。GPT Image 2.5を選んでください。');
    const t = { model: m.id, prompt: input.prompt, count: integer(input.count, 1, 10, 1, '枚数'), size: input.size || (input.output_format === 'gif' ? '512x512' : '1024x1024'), quality: choose(input.quality, m.quality, 'medium', '品質'), background: choose(input.background, ['auto', 'opaque', 'transparent'], 'auto', '背景'), output_format: choose(input.output_format, m.formats, 'png', '形式'), moderation: choose(input.moderation, ['auto', 'low'], 'auto', 'フィルター'), reference_ids: input.reference_ids ?? [], mask_id: input.mask_id || null, markup_id: input.markup_id || null };
    if (t.size !== 'auto') {
        const match = /^(\d{2,4})x(\d{2,4})$/.exec(t.size);
        if (!match)
            fail('解像度は幅x高さで指定してください。');
        const w = Number(match[1]), h = Number(match[2]);
        if (!m.custom_size && !m.sizes.includes(t.size))
            fail('このモデルは選択式の解像度のみ対応しています。');
        if (m.custom_size && !(t.output_format === 'gif' && m.gif_sizes?.includes(t.size)) && (w % 16 || h % 16 || Math.max(w, h) > 3840 || Math.max(w, h) / Math.min(w, h) > 3 || w * h < 655360 || w * h > 8294400))
            fail('解像度は16の倍数、長辺3840以内、縦横比3:1以内、655,360〜8,294,400画素で指定してください。');
    }
    if (!Array.isArray(t.reference_ids) || t.reference_ids.length > 16 || t.reference_ids.some(id => !UUID.test(id)) || new Set(t.reference_ids).size !== t.reference_ids.length)
        fail('参照画像は重複しない16枚以内で指定してください。');
    for (const k of ['mask_id', 'markup_id'])
        if (t[k] && !UUID.test(t[k]))
            fail('編集画像を選び直してください。');
    if ((t.mask_id || t.markup_id) && !t.reference_ids.length)
        fail('マスク・描き込みには元画像が必要です。');
    if (t.mask_id && t.markup_id)
        fail('マスクと描き込みは同時に使用できません。');
    if (t.markup_id && mode === 'background')
        fail('描き込み指示は直接編集または一括処理を選んでください。');
    if (t.markup_id && !m.complexity)
        fail('描き込み指示に対応する2.5／2.6モデルを選んでください。');
    if (t.background === 'transparent' && !['png', 'webp'].includes(t.output_format))
        fail('背景透過にはPNGまたはWebPを選んでください。');
    if (input.output_compression !== undefined && input.output_compression !== null) {
        if (!['jpeg', 'webp'].includes(t.output_format))
            fail('圧縮率はJPEG／WebPで指定できます。');
        t.output_compression = integer(input.output_compression, 0, 100, 100, '圧縮率');
    }
    if (input.complexity) {
        if (!m.complexity)
            fail('このモデルは複雑さ設定に対応していません。');
        t.complexity = choose(input.complexity, ['low', 'medium', 'high'], 'high', '複雑さ');
    }
    if (input.input_fidelity) {
        if (!m.input_fidelity.includes(input.input_fidelity) || !t.reference_ids.length)
            fail('この入力忠実度は指定できません。');
        t.input_fidelity = input.input_fidelity;
    }
    if (input.partial_images) {
        if (mode !== 'direct')
            fail('途中画像は直接接続モードで利用できます。');
        t.partial_images = integer(input.partial_images, 0, 3, 0, '途中画像');
    }
    if (t.output_format === 'svg') {
        if (t.reference_ids.length || t.mask_id || t.markup_id || t.partial_images)
            fail('SVGは新規生成で使用してください。参照・編集・途中表示との併用は未対応です。');
        if (input.svg) {
            if (typeof input.svg !== 'object' || !/^gpt-[a-zA-Z0-9.-]{1,60}$/.test(input.svg.model || ''))
                fail('SVG作成モデルを確認してください。');
            t.svg = { model: input.svg.model };
            if (input.svg.reasoning_effort)
                t.svg.reasoning_effort = choose(input.svg.reasoning_effort, ['minimal', 'low', 'medium', 'high', 'xhigh'], 'medium', 'SVG推論');
        }
    }
    else if (input.svg)
        fail('SVG設定はSVG形式で使用してください。');
    if (t.output_format === 'gif') {
        if (t.mask_id || t.markup_id || t.partial_images)
            fail('GIFはマスク・描き込み・途中表示と併用できません。');
        t.frame_count = integer(input.frame_count, 2, 16, 9, 'フレーム数');
        t.frame_duration_ms = integer(input.frame_duration_ms, 20, 655350, 200, 'フレーム間隔');
    }
    else if (input.frame_count !== undefined || input.frame_duration_ms !== undefined)
        fail('フレーム設定はGIF形式で使用してください。');
    return t;
}
export function normalizeSubmission(input) {
    if (!input || !UUID.test(input.request_id || ''))
        fail('受付IDを確認してください。');
    const mode = input.mode || 'background';
    if (!Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > 20)
        fail('一度に1〜20タスクを登録してください。');
    const tasks = input.tasks.map(t => normalizeTask(t, mode));
    if (tasks.reduce((n, t) => n + t.count, 0) > 50)
        fail('一度の受付は50枚までです。');
    const max = input.max_cost_usd ?? null;
    if (max !== null && (!Number.isFinite(max) || max <= 0 || max > 10000))
        fail('今回の受付予算を確認してください。');
    return { request_id: input.request_id, mode, tasks, max_cost_usd: max };
}
