import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {connectionStatus, getApiKey, saveApiKey, validateApiKey} from '../lib/images/credentials.mjs';
import {inspectImage, saveAsset, getAsset, listAssets, readAssetBytes, beginAssetImport, uploadAssetPiece, finishAssetImport, IMAGE_PIECE_BYTES, IMAGE_MAX_BYTES, MASK_MAX_BYTES} from '../lib/images/assets.mjs';

const API_KEY = 'sk-proj-' + 'test_only_not_a_live_credential_'.repeat(3);
const ID = '11111111-1111-4111-8111-111111111111';
const hash = b => createHash('sha256').update(b).digest('hex');
function fixture() {
  const records = new Map(), objects = new Map(), locks = new Set();
  const recordKey = (owner, kind, id) => JSON.stringify([owner, kind, id]);
  function store(owner = 'owner') {
    return {
      owner, key: (kind, id) => `${owner}/${kind}/${id}`,
      get: async (kind, id) => structuredClone(records.get(recordKey(owner, kind, id)) ?? null),
      put: async (kind, id, value) => {records.set(recordKey(owner, kind, id), structuredClone(value));return value;},
      list: async kind => [...records].filter(([key]) => {const [o, k] = JSON.parse(key);return o === owner && k === kind;}).map(([, value]) => structuredClone(value)),
      remove: async (kind, id) => records.delete(recordKey(owner, kind, id)),
      scopedLock: async scope => {const key = owner + ':' + scope;if (locks.has(key)) throw new Error('busy');locks.add(key);return key;},
      scopedUnlock: async key => locks.delete(key),
      bucket: {
        put: async (key, value) => objects.set(key, Buffer.from(value)),
        get: async key => objects.has(key) ? {arrayBuffer: async () => Uint8Array.from(objects.get(key)).buffer} : null,
        delete: async keys => {for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);},
      },
    };
  }
  return {records, objects, store, recordKey};
}

function png({width = 1, height = 1, alpha = true, extra = 0} = {}) {
  const chunk = (type, data) => {const b = Buffer.alloc(data.length + 12);b.writeUInt32BE(data.length);b.write(type, 4);data.copy(b, 8);return b;};
  const header = Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height, 4);header[8] = 8;header[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), ...(extra ? [chunk('tEXt', Buffer.alloc(extra))] : []), chunk('IDAT', Buffer.from('789c6360000000020001', 'hex')), chunk('IEND', Buffer.alloc(0))]);
}

test('API keys are encrypted with fresh nonces and never present in records or public status', async () => {
  const f = fixture(), store = f.store(), env = {IMAGE_SECRET_KEY: randomBytes(32).toString('base64')};
  assert.deepEqual(await connectionStatus(store, env), {configured: false, key_storage_ready: true, source: null});
  assert.deepEqual(await saveApiKey(store, env, API_KEY), {configured: true});
  const first = await store.get('image_secret', 'openai');
  assert.equal(JSON.stringify([...f.records]).includes(API_KEY), false);
  assert.equal(JSON.stringify(await connectionStatus(store, env)).includes(API_KEY), false);
  assert.equal(await getApiKey(store, env), API_KEY);
  await saveApiKey(store, env, API_KEY);
  const second = await store.get('image_secret', 'openai');
  assert.notEqual(second.iv, first.iv);assert.notEqual(second.ciphertext, first.ciphertext);
});

test('ciphertext is bound to its owner and rejects tampering without exposing key material', async () => {
  const f = fixture(), env = {IMAGE_SECRET_KEY: randomBytes(32).toString('base64')}, store = f.store();
  await saveApiKey(store, env, API_KEY);
  const saved = await store.get('image_secret', 'openai');
  await f.store('other').put('image_secret', 'openai', saved);
  await assert.rejects(getApiKey(f.store('other'), env), error => !error.message.includes(API_KEY));
  const bytes = Buffer.from(saved.ciphertext, 'base64');bytes[0] ^= 1;saved.ciphertext = bytes.toString('base64');
  await store.put('image_secret', 'openai', saved);
  await assert.rejects(getApiKey(store, env), /再登録/);
});

test('missing wrapping key prevents persistence while runtime keys take precedence', async () => {
  const f = fixture(), store = f.store();
  await assert.rejects(saveApiKey(store, {}, API_KEY), /保存設定/);assert.equal(f.records.size, 0);
  await assert.rejects(saveApiKey(store, {IMAGE_SECRET_KEY: Buffer.alloc(31).toString('base64')}, API_KEY));
  const env = {IMAGE_SECRET_KEY: randomBytes(32).toString('base64')};
  await saveApiKey(store, env, API_KEY);
  assert.equal(await getApiKey(store, {...env, OPENAI_API_KEY: ('sk-' + 'test-fixture-not-a-key'.repeat(3))}), ('sk-' + 'test-fixture-not-a-key'.repeat(3)));
  assert.equal((await connectionStatus(store, {OPENAI_API_KEY: API_KEY})).source, 'runtime');
});

test('invalid key formats are rejected without including the submitted string', () => {
  for (const key of ['secret_value', 'sk-a', 'sk-' + 'a'.repeat(1022), 'sk-abc\nprivate_value']) {
    assert.throws(() => validateApiKey(key), error => !error.message.includes(key));
  }
  assert.equal(validateApiKey('  ' + API_KEY + '  '), API_KEY);
});

test('input inspection identifies PNG, rejects mismatches, truncation and oversized dimensions', () => {
  assert.deepEqual(inspectImage(png()), {mime: 'image/png', width: 1, height: 1, has_alpha: true, orientation: 1, bytes: png().length});
  assert.throws(() => inspectImage(png(), {mime: 'image/jpeg'}), /一致/);
  assert.throws(() => inspectImage(png().subarray(0, 40)));
  assert.throws(() => inspectImage(Buffer.from('<svg><script>alert(1)</script></svg>'), {mime: 'image/svg+xml'}));
  assert.throws(() => inspectImage(png({width: 0})), /寸法/);
  assert.throws(() => inspectImage(png({width: 65535, height: 65535})), /寸法/);
  assert.throws(() => inspectImage(Buffer.alloc(IMAGE_MAX_BYTES + 1)), /50MB/);
});

test('mask and markup need PNG alpha representation; mask size cap is independent of reference cap', () => {
  assert.equal(inspectImage(png(), {kind: 'mask'}).has_alpha, true);
  assert.throws(() => inspectImage(png({alpha: false}), {kind: 'mask'}), /透明/);
  assert.throws(() => inspectImage(png({alpha: false}), {kind: 'markup'}), /透明/);
  const large = png({extra: MASK_MAX_BYTES});
  assert.ok(inspectImage(large, {kind: 'reference'}).bytes > MASK_MAX_BYTES);
  assert.throws(() => inspectImage(large, {kind: 'mask'}), /4MB/);
});

test('JPEG and WebP dimensions are parsed with strict file framing', () => {
  const jpeg = Buffer.from('ffd8ffc0000b080010002003011100ffda0008010100003f0000ffd9', 'hex');
  assert.equal(inspectImage(jpeg).width, 32);assert.equal(inspectImage(jpeg).height, 16);
  assert.throws(() => inspectImage(jpeg.subarray(0, jpeg.length - 1)), /途中/);
  const webp = Buffer.alloc(26);webp.write('RIFF');webp.writeUInt32LE(18,4);webp.write('WEBP',8);webp.write('VP8L',12);webp.writeUInt32LE(5,16);webp[20] = 0x2f;webp.writeUInt32LE((31 | (15 << 14) | 0x10000000) >>> 0,21);
  assert.equal(inspectImage(webp).width,32);assert.equal(inspectImage(webp).height,16);assert.equal(inspectImage(webp).has_alpha,true);
  webp.writeUInt32LE(100,4);assert.throws(() => inspectImage(webp), /途中/);
});

test('references use owner-only image namespaces, sanitized filenames and integrity checks', async () => {
  const f = fixture(), store = f.store(), bytes = png();
  f.objects.set('owner/prepared/voice-sample', Buffer.from('keep'));
  const asset = await saveAsset(store, {bytes, mime: 'image/png', name: '../../sample\0.png', kind: 'reference'});
  assert.equal(asset.name, 'sample.png');assert.equal(asset.kind, 'reference');assert.match(asset.url, /^\/api\/images\/assets\//);
  assert.deepEqual(await listAssets(store), [asset]);assert.deepEqual(await readAssetBytes(store, asset.id), bytes);
  assert.equal(await getAsset(f.store('other'), asset.id), null);
  await assert.rejects(readAssetBytes(f.store('other'), asset.id), /本人/);
  f.objects.get(store.key('image-inputs', asset.id))[40] ^= 1;
  await assert.rejects(readAssetBytes(store, asset.id), /整合性/);
  assert.equal(f.objects.get('owner/prepared/voice-sample').toString(), 'keep');
  assert.equal(JSON.stringify(asset).includes('sha256'), false);
});

async function begin(store, bytes, extra = {}) {
  return beginAssetImport(store, {import_id: ID, name: 'reference.png', mime: 'image/png', kind: 'reference', total_bytes: bytes.length, sha256: hash(bytes), ...extra});
}

test('chunked image import is resumable, ordered, immutable and finalizes without touching voice data', async () => {
  const f = fixture(), store = f.store(), bytes = png({extra: IMAGE_PIECE_BYTES});
  f.objects.set('owner/prepared/voice-sample', Buffer.from('keep'));
  assert.equal((await begin(store, bytes)).next_index, 0);
  await assert.rejects(uploadAssetPiece(store, {import_id: ID, index: 1, base64: bytes.subarray(IMAGE_PIECE_BYTES).toString('base64')}), /順番/);
  for (let index = 0; index < Math.ceil(bytes.length / IMAGE_PIECE_BYTES); index++) {
    const data = bytes.subarray(index * IMAGE_PIECE_BYTES, (index + 1) * IMAGE_PIECE_BYTES).toString('base64');
    const first = await uploadAssetPiece(store, {import_id: ID, index, base64: data});
    assert.deepEqual(await uploadAssetPiece(store, {import_id: ID, index, base64: data}), first);
  }
  const done = await finishAssetImport(store, {import_id: ID});
  assert.equal(done.state, 'ready');assert.equal(done.asset_id, ID);
  assert.deepEqual(await readAssetBytes(store, ID), bytes);
  assert.deepEqual(await finishAssetImport(store, {import_id: ID}), done);
  assert.equal([...f.objects.keys()].some(key => key.includes('/image-pieces/')), false);
  assert.equal(f.objects.get('owner/prepared/voice-sample').toString(), 'keep');
  const different = Buffer.from(bytes.subarray(0, IMAGE_PIECE_BYTES));different[100] ^= 1;
  await assert.rejects(uploadAssetPiece(store, {import_id: ID, index: 0, base64: different.toString('base64')}), /一致/);
  await assert.rejects(begin(store, bytes, {name: 'changed.png'}), /別の画像/);
  await assert.rejects(finishAssetImport(f.store('other'), {import_id: ID}), /見つかりません/);
});

test('partial, corrupt and wrong-hash imports never publish an asset', async () => {
  const f = fixture(), store = f.store(), bytes = png();
  await begin(store, bytes, {sha256: '0'.repeat(64)});
  await assert.rejects(finishAssetImport(store, {import_id: ID}), /全データ/);
  await assert.rejects(uploadAssetPiece(store, {import_id: ID, index: 0, base64: '!!!!'}));
  await uploadAssetPiece(store, {import_id: ID, index: 0, base64: bytes.toString('base64')});
  await assert.rejects(finishAssetImport(store, {import_id: ID}), /元ファイル/);
  assert.deepEqual(await listAssets(store), []);
  assert.equal([...f.objects.keys()].some(key => key.includes('/image-inputs/')), false);
});

test('expired pieces are cleaned on next begin while completed assets remain', async () => {
  const f = fixture(), store = f.store(), bytes = png();
  const asset = await saveAsset(store, {bytes, mime: 'image/png', name: 'keep.png'});
  await begin(store, bytes);await uploadAssetPiece(store, {import_id: ID, index: 0, base64: bytes.toString('base64')});
  const record = await store.get('image_imports', ID);record.expires_at = '2000-01-01T00:00:00Z';await store.put('image_imports', ID, record);
  await assert.rejects(finishAssetImport(store, {import_id: ID}), /期限/);
  await begin(store, bytes, {import_id: '22222222-2222-4222-8222-222222222222'});
  assert.equal(await store.get('image_imports', ID), null);
  assert.equal(f.objects.has(`owner/image-pieces/${ID}/0`), false);
  assert.ok(await getAsset(store, asset.id));
});
