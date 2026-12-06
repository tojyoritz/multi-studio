import { createHash, randomUUID } from 'node:crypto';
export const IMAGE_PIECE_BYTES = 32768;
export const IMAGE_MAX_BYTES = 50000000 - 1;
export const MASK_MAX_BYTES = 4000000 - 1;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const DIGEST = /^[a-f\d]{64}$/;
const IMPORT_TTL = 24 * 60 * 60 * 1000;
const KINDS = new Set(['reference', 'mask', 'markup']);
const b64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesOf = value => Buffer.isBuffer(value) ? value : value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value instanceof ArrayBuffer ? Buffer.from(value) : null;
const id = value => { if (!UUID.test(value || ''))
    throw new Error('画像IDを確認してください。'); return value; };
const nameOf = value => (typeof value === 'string' ? value.split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 150) : '') || 'reference-image';
function dimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 65535 || height > 65535 || width * height > 268435456) {
        throw new Error('画像の寸法が不正、または大きすぎます。');
    }
}
function pngInfo(b) {
    if (b.length < 45 || !b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || b.readUInt32BE(8) !== 13 || b.toString('ascii', 12, 16) !== 'IHDR')
        return null;
    const width = b.readUInt32BE(16), height = b.readUInt32BE(20), depth = b[24], color = b[25];
    if (!({ 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] })[color]?.includes(depth) || b[26] !== 0 || b[27] !== 0 || b[28] > 1)
        throw new Error('PNGの形式を確認してください。');
    let offset = 8, data = false, end = false, hasAlpha = [4, 6].includes(color);
    while (offset + 12 <= b.length) {
        const size = b.readUInt32BE(offset), type = b.toString('ascii', offset + 4, offset + 8);
        if (size > b.length - offset - 12)
            throw new Error('PNGファイルが途中で切れています。');
        if (type === 'IDAT')
            data = true;
        if (type === 'tRNS')
            hasAlpha = true;
        offset += size + 12;
        if (type === 'IEND') {
            if (size !== 0)
                throw new Error('PNGの終端が不正です。');
            end = true;
            break;
        }
    }
    if (!data || !end || offset !== b.length)
        throw new Error('完全なPNG画像を指定してください。');
    return { mime: 'image/png', width, height, has_alpha: hasAlpha, orientation: 1 };
}
function exifOrientation(b, start, end) {
    try {
        if (b.toString('ascii', start, start + 6) !== 'Exif\0\0')
            return 1;
        const base = start + 6, little = b.toString('ascii', base, base + 2) === 'II';
        if (!little && b.toString('ascii', base, base + 2) !== 'MM')
            return 1;
        const u16 = at => { if (at < base || at + 2 > end)
            throw new Error(); return little ? b.readUInt16LE(at) : b.readUInt16BE(at); };
        const u32 = at => { if (at < base || at + 4 > end)
            throw new Error(); return little ? b.readUInt32LE(at) : b.readUInt32BE(at); };
        if (u16(base + 2) !== 42)
            return 1;
        const table = base + u32(base + 4), count = u16(table);
        if (count > 512)
            return 1;
        for (let n = 0; n < count; n++) {
            const p = table + 2 + n * 12;
            if (p + 12 > end)
                return 1;
            if (u16(p) === 0x0112 && u16(p + 2) === 3 && u32(p + 4) === 1) {
                const value = u16(p + 8);
                return value >= 1 && value <= 8 ? value : 1;
            }
        }
    }
    catch { }
    return 1;
}
function jpegInfo(b) {
    if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8)
        return null;
    if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9)
        throw new Error('JPEGファイルが途中で切れています。');
    let offset = 2, width, height, orientation = 1, sawScan = false;
    while (offset < b.length - 2) {
        if (b[offset++] !== 0xff)
            throw new Error('JPEGの構造が不正です。');
        while (b[offset] === 0xff)
            offset++;
        const marker = b[offset++];
        if (marker === 0xda) {
            sawScan = true;
            break;
        }
        if (marker === 0xd9)
            break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
            continue;
        if (offset + 2 > b.length)
            throw new Error('JPEGファイルが途中で切れています。');
        const length = b.readUInt16BE(offset);
        if (length < 2 || offset + length > b.length)
            throw new Error('JPEGの区間が不正です。');
        if (marker === 0xe1)
            orientation = exifOrientation(b, offset + 2, offset + length);
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
            if (length < 8)
                throw new Error('JPEGの寸法を読み取れません。');
            height = b.readUInt16BE(offset + 3);
            width = b.readUInt16BE(offset + 5);
        }
        offset += length;
    }
    if (!width || !height || !sawScan)
        throw new Error('JPEGの寸法を読み取れません。');
    return { mime: 'image/jpeg', width: orientation >= 5 ? height : width, height: orientation >= 5 ? width : height, has_alpha: false, orientation };
}
function webpInfo(b) {
    if (b.length < 20 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP')
        return null;
    if (b.readUInt32LE(4) !== b.length - 8)
        throw new Error('WebPファイルが途中で切れています。');
    let offset = 12, width, height, data = false, hasAlpha = false;
    while (offset + 8 <= b.length) {
        const type = b.toString('ascii', offset, offset + 4), size = b.readUInt32LE(offset + 4), start = offset + 8;
        if (size > b.length - start)
            throw new Error('WebPの区間が不正です。');
        if (type === 'VP8X' && size >= 10) {
            hasAlpha ||= Boolean(b[start] & 0x10);
            width = b.readUIntLE(start + 4, 3) + 1;
            height = b.readUIntLE(start + 7, 3) + 1;
        }
        else if (type === 'VP8L' && size >= 5 && b[start] === 0x2f) {
            const bits = b.readUInt32LE(start + 1);
            width ??= (bits & 0x3fff) + 1;
            height ??= ((bits >>> 14) & 0x3fff) + 1;
            hasAlpha ||= Boolean(bits & 0x10000000);
            data = true;
        }
        else if (type === 'VP8 ' && size >= 10 && b[start + 3] === 0x9d && b[start + 4] === 1 && b[start + 5] === 0x2a) {
            width ??= b.readUInt16LE(start + 6) & 0x3fff;
            height ??= b.readUInt16LE(start + 8) & 0x3fff;
            data = true;
        }
        else if (type === 'ANMF' && size >= 16)
            data = true;
        offset = start + size + (size % 2);
    }
    if (!data || !width || !height || offset !== b.length)
        throw new Error('WebPの寸法を読み取れません。');
    return { mime: 'image/webp', width, height, has_alpha: hasAlpha, orientation: 1 };
}
export function inspectImage(value, { mime = '', kind = 'reference' } = {}) {
    const bytes = bytesOf(value);
    if (!bytes || !bytes.length || bytes.length > IMAGE_MAX_BYTES)
        throw new Error('画像は50MB未満のPNG・JPEG・WebPを指定してください。');
    if (!KINDS.has(kind))
        throw new Error('画像の用途を確認してください。');
    const info = pngInfo(bytes) || jpegInfo(bytes) || webpInfo(bytes);
    if (!info)
        throw new Error('PNG・JPEG・WebPの画像ファイルを指定してください。');
    const declared = String(mime).toLowerCase().split(';')[0].trim().replace(/^image\/jpg$/, 'image/jpeg');
    if (declared && declared !== info.mime && declared !== 'application/octet-stream')
        throw new Error('ファイルの内容と画像形式が一致しません。');
    dimensions(info.width, info.height);
    if (kind !== 'reference' && (info.mime !== 'image/png' || !info.has_alpha))
        throw new Error('マスクと描き込みには透明部分を持つPNGを指定してください。');
    if (kind === 'mask' && bytes.length > MASK_MAX_BYTES)
        throw new Error('マスクは4MB未満のPNGを指定してください。');
    return { ...info, bytes: bytes.length };
}
function publicAsset(record) {
    if (!record)
        return null;
    return { id: record.id, url: `/api/images/assets/${record.id}`, name: record.name, mime: record.mime, width: record.width, height: record.height, bytes: record.bytes, kind: record.kind, has_alpha: record.has_alpha, orientation: record.orientation || 1, created_at: record.created_at };
}
async function saveWithId(store, { bytes: value, mime, name, kind = 'reference' }, assetId) {
    id(assetId);
    const bytes = bytesOf(value), info = inspectImage(bytes, { mime, kind }), digest = hash(bytes);
    const prior = await store.get('image_assets', assetId);
    if (prior && prior.sha256 !== digest)
        throw new Error('この画像IDには別のファイルが保存されています。');
    const record = prior || { id: assetId, name: nameOf(name), ...info, kind, sha256: digest, created_at: new Date().toISOString() };
    await store.bucket.put(store.key('image-inputs', assetId), bytes, { httpMetadata: { contentType: info.mime } });
    await store.put('image_assets', assetId, record);
    return publicAsset(record);
}
export async function saveAsset(store, input) { return saveWithId(store, input, randomUUID()); }
export async function getAsset(store, assetId) { return publicAsset(await store.get('image_assets', id(assetId))); }
export async function listAssets(store) { return (await store.list('image_assets')).map(publicAsset); }
export async function readAssetBytes(store, assetId) {
    const record = await store.get('image_assets', id(assetId));
    if (!record)
        throw new Error('この画像を利用できません。本人の画像一覧から選んでください。');
    const object = await store.bucket.get(store.key('image-inputs', assetId));
    if (!object)
        throw new Error('保存画像を取得できません。参照画像を再度添付してください。');
    const bytes = Buffer.from(await object.arrayBuffer());
    if (bytes.length !== record.bytes || hash(bytes) !== record.sha256)
        throw new Error('保存画像の整合性を確認できません。');
    return bytes;
}
async function locked(store, importId, work) {
    const lock = await store.scopedLock('image-import:' + importId);
    try {
        return await work();
    }
    finally {
        await store.scopedUnlock(lock);
    }
}
function importView(record) {
    return { import_id: record.id, state: record.state, name: record.name, total_bytes: record.total_bytes, piece_bytes: IMAGE_PIECE_BYTES, total_pieces: Math.ceil(record.total_bytes / IMAGE_PIECE_BYTES), next_index: record.next_index, received_pieces: record.next_index, expires_at: record.expires_at, ...(record.state === 'ready' ? { asset_id: record.asset_id, asset: record.asset } : {}) };
}
async function readImport(store, importId) {
    const record = await store.get('image_imports', id(importId));
    if (!record)
        throw new Error('画像の取り込みが見つかりません。');
    if (record.state !== 'ready' && Date.parse(record.expires_at) <= Date.now())
        throw new Error('画像の取り込み期限が切れました。新しいIDで取り込み直してください。');
    return record;
}
async function removePieces(store, record) {
    const keys = Array.from({ length: Math.ceil(record.total_bytes / IMAGE_PIECE_BYTES) }, (_, n) => store.key('image-pieces', record.id + '/' + n));
    for (let n = 0; n < keys.length; n += 500)
        await store.bucket.delete(keys.slice(n, n + 500));
}
export async function beginAssetImport(store, input) {
    const importId = id(input?.import_id), kind = input.kind || 'reference', name = nameOf(input.name), mime = String(input.mime || '').toLowerCase();
    if (!KINDS.has(kind) || !['image/png', 'image/jpeg', 'image/webp'].includes(mime) || !Number.isInteger(input.total_bytes) || input.total_bytes < 20 || input.total_bytes > (kind === 'mask' ? MASK_MAX_BYTES : IMAGE_MAX_BYTES) || !DIGEST.test(input.sha256 || ''))
        throw new Error('画像の取り込み情報を確認してください。');
    const signature = hash(JSON.stringify([name, mime, kind, input.total_bytes, input.sha256]));
    return locked(store, importId, async () => {
        const prior = await store.get('image_imports', importId);
        if (prior) {
            if (prior.signature !== signature)
                throw new Error('同じ取り込みIDを別の画像には使えません。');
            return importView(await readImport(store, importId));
        }
        const records = await store.list('image_imports');
        for (const record of records)
            if (record.state !== 'ready' && Date.parse(record.expires_at) <= Date.now()) {
                await removePieces(store, record);
                await store.remove('image_imports', record.id);
            }
        if (records.filter(r => r.state !== 'ready' && Date.parse(r.expires_at) > Date.now()).length >= 4)
            throw new Error('未完了の画像取り込みは4件までです。先の取り込みを完了してください。');
        const record = { id: importId, name, mime, kind, total_bytes: input.total_bytes, sha256: input.sha256, signature, state: 'uploading', next_index: 0, digests: [], created_at: new Date().toISOString(), expires_at: new Date(Date.now() + IMPORT_TTL).toISOString() };
        await store.put('image_imports', importId, record);
        return importView(record);
    });
}
export async function uploadAssetPiece(store, input) {
    const importId = id(input?.import_id);
    if (!Number.isInteger(input.index) || input.index < 0 || typeof input.base64 !== 'string' || input.base64.length > 43692 || !b64Pattern.test(input.base64))
        throw new Error('画像の分割データを確認してください。');
    const bytes = Buffer.from(input.base64, 'base64');
    if (bytes.toString('base64') !== input.base64)
        throw new Error('画像の分割データを確認してください。');
    return locked(store, importId, async () => {
        const record = await readImport(store, importId), total = Math.ceil(record.total_bytes / IMAGE_PIECE_BYTES);
        if (input.index >= total || bytes.length !== Math.min(IMAGE_PIECE_BYTES, record.total_bytes - input.index * IMAGE_PIECE_BYTES))
            throw new Error('画像の分割位置またはサイズが不正です。');
        const digest = hash(bytes);
        if (input.index < record.next_index) {
            if (record.digests[input.index] !== digest)
                throw new Error('受信済みの画像データと一致しません。');
            if (record.state !== 'ready')
                await store.bucket.put(store.key('image-pieces', importId + '/' + input.index), bytes);
            return importView(record);
        }
        if (record.state !== 'uploading' || input.index !== record.next_index)
            throw new Error('画像の分割データを先頭から順番に送信してください。');
        await store.bucket.put(store.key('image-pieces', importId + '/' + input.index), bytes);
        record.digests.push(digest);
        record.next_index++;
        await store.put('image_imports', importId, record);
        return importView(record);
    });
}
export async function finishAssetImport(store, input) {
    const importId = id(input?.import_id);
    return locked(store, importId, async () => {
        const record = await readImport(store, importId);
        if (record.state === 'ready') {
            await removePieces(store, record);
            return importView(record);
        }
        if (record.next_index !== Math.ceil(record.total_bytes / IMAGE_PIECE_BYTES))
            throw new Error('画像の全データを送信してから完了してください。');
        const bytes = Buffer.alloc(record.total_bytes);
        for (let n = 0; n < record.next_index; n++) {
            const object = await store.bucket.get(store.key('image-pieces', importId + '/' + n));
            if (!object)
                throw new Error('画像の一部が見つかりません。同じ分割データを再送してください。');
            const piece = Buffer.from(await object.arrayBuffer());
            if (piece.length !== Math.min(IMAGE_PIECE_BYTES, record.total_bytes - n * IMAGE_PIECE_BYTES) || hash(piece) !== record.digests[n])
                throw new Error('画像の分割データの整合性を確認できません。');
            piece.copy(bytes, n * IMAGE_PIECE_BYTES);
        }
        if (hash(bytes) !== record.sha256)
            throw new Error('取り込んだ画像が元ファイルと一致しません。');
        const asset = await saveWithId(store, { ...record, bytes }, importId);
        record.state = 'ready';
        record.asset_id = asset.id;
        record.asset = asset;
        await store.put('image_imports', importId, record);
        await removePieces(store, record);
        return importView(record);
    });
}
