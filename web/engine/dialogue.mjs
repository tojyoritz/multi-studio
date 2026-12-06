export function compileText(i) { if (!['ja', 'en', 'zh'].includes(i.language) || !['drama-3', 's2.1-pro'].includes(i.model))
    throw new Error('言語・モデルを選び直してください。'); if (typeof i.text !== 'string' || !i.text.trim())
    throw new Error('セリフを入力してください。'); if (i.direction && (typeof i.direction !== 'string' || /[\[\]<>]/.test(i.direction) || i.direction.length > 400))
    throw new Error('演技メモは括弧タグを付けず400文字以内にしてください。'); if (i.voice_id && !/^[a-f\d]{32}$/i.test(i.voice_id))
    throw new Error('声を選び直してください。'); const text = i.direction?.trim() ? `[${i.direction.trim()}] ${i.text}` : i.text; if (new TextEncoder().encode(text).length > 30000)
    throw new Error('セリフを分けて生成してください。'); return text; }
