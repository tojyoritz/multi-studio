import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

const SECRET_KIND = 'image_secret';
const SECRET_ID = 'openai';
const ENVELOPE_VERSION = 1;

function ownerAAD(store) {
  if (typeof store?.owner !== 'string' || !store.owner || store.owner.length > 300 || /[\x00-\x1f]/.test(store.owner)) {
    throw new Error('本人の接続情報を確認できません。サイトを開き直してください。');
  }
  return Buffer.from(JSON.stringify(['multistudio', 'openai-api-key', ENVELOPE_VERSION, store.owner]), 'utf8');
}

function wrappingKey(env) {
  const value = env?.IMAGE_SECRET_KEY;
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === value ? bytes : null;
}

export function validateApiKey(value) {
  // The provider validates scope and availability. This only rejects malformed input.
  if (typeof value !== 'string' || !/^sk-[A-Za-z0-9_-]{16,1021}$/.test(value.trim())) {
    throw new Error('OpenAI APIキーの形式を確認してください。キーはこの接続欄だけに入力してください。');
  }
  return value.trim();
}

export async function connectionStatus(store, env) {
  const saved = await store.get(SECRET_KIND, SECRET_ID);
  return {
    configured: Boolean(typeof env?.OPENAI_API_KEY === 'string' && env.OPENAI_API_KEY.trim()) || Boolean(saved?.v === ENVELOPE_VERSION && saved?.ciphertext),
    key_storage_ready: Boolean(wrappingKey(env)),
    source: env?.OPENAI_API_KEY ? 'runtime' : saved?.ciphertext ? 'owner' : null,
  };
}

export async function saveApiKey(store, env, apiKey) {
  const key = wrappingKey(env);
  if (!key) throw new Error('秘密情報の保存設定を確認できません。サイト管理者に連絡してください。');
  const value = validateApiKey(apiKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(ownerAAD(store));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  await store.put(SECRET_KIND, SECRET_ID, {
    v: ENVELOPE_VERSION,
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    updated_at: new Date().toISOString(),
  });
  return {configured: true};
}

export async function getApiKey(store, env) {
  if (typeof env?.OPENAI_API_KEY === 'string' && env.OPENAI_API_KEY.trim()) {
    return validateApiKey(env.OPENAI_API_KEY);
  }
  const saved = await store.get(SECRET_KIND, SECRET_ID);
  if (!saved) return null;
  const key = wrappingKey(env);
  if (!key) throw new Error('保存済みキーを利用するためのサーバー設定を確認してください。');
  try {
    if (saved.v !== ENVELOPE_VERSION || typeof saved.iv !== 'string' || typeof saved.tag !== 'string' || typeof saved.ciphertext !== 'string' || saved.ciphertext.length > 1500) throw new Error();
    const iv = Buffer.from(saved.iv, 'base64'), tag = Buffer.from(saved.tag, 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(ownerAAD(store));
    decipher.setAuthTag(tag);
    const value = Buffer.concat([decipher.update(Buffer.from(saved.ciphertext, 'base64')), decipher.final()]).toString('utf8');
    return validateApiKey(value);
  } catch {
    throw new Error('保存済みのOpenAI接続を読み出せません。本人専用の接続欄で再登録してください。');
  }
}
