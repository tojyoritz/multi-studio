export class Store {
    constructor(db, bucket, owner) { this.db = db; this.bucket = bucket; this.owner = owner; }
    async get(kind, id) { const r = await this.db.prepare('SELECT value FROM voice_records WHERE owner=? AND kind=? AND id=?').bind(this.owner, kind, id).first(); return r ? JSON.parse(r.value) : null; }
    async put(kind, id, value) { await this.db.prepare('INSERT INTO voice_records(owner,kind,id,value,updated) VALUES(?,?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET value=excluded.value,updated=excluded.updated').bind(this.owner, kind, id, JSON.stringify(value), Date.now()).run(); return value; }
    async remove(kind, id) { await this.db.prepare('DELETE FROM voice_records WHERE owner=? AND kind=? AND id=?').bind(this.owner, kind, id).run(); }
    async list(kind) { const r = await this.db.prepare('SELECT value FROM voice_records WHERE owner=? AND kind=? ORDER BY updated DESC LIMIT 500').bind(this.owner, kind).all(); return r.results.map(r => JSON.parse(r.value)); }
    async lock() { const token = crypto.randomUUID(), now = Date.now(); const r = await this.db.prepare('INSERT INTO voice_locks(owner,token,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE voice_locks.expires<?').bind(this.owner, token, now + 600000, now).run(); if (!r.meta.changes)
        throw new Error('前の処理が終わるまでお待ちください。'); return token; }
    async unlock(token) { await this.db.prepare('DELETE FROM voice_locks WHERE owner=? AND token=?').bind(this.owner, token).run(); }
    async busy() { return !!await this.db.prepare('SELECT owner FROM voice_locks WHERE owner=? AND expires>?').bind(this.owner, Date.now()).first(); }
    async scopedLock(scope) { const owner = JSON.stringify([this.owner, 'voice-import', scope]), token = crypto.randomUUID(), now = Date.now(); const r = await this.db.prepare('INSERT INTO voice_locks(owner,token,expires) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE voice_locks.expires<?').bind(owner, token, now + 120000, now).run(); if (!r.meta.changes)
        throw new Error('This import is being finalized. Check its state before retrying.'); return { owner, token }; }
    async scopedUnlock(lock) { await this.db.prepare('DELETE FROM voice_locks WHERE owner=? AND token=?').bind(lock.owner, lock.token).run(); }
    async claimImportPart(id, digest) { await this.db.prepare('INSERT INTO voice_records(owner,kind,id,value,updated) VALUES(?,?,?,?,?) ON CONFLICT(owner,kind,id) DO NOTHING').bind(this.owner, 'import-parts', id, JSON.stringify({ digest }), Date.now()).run(); return this.get('import-parts', id); }
    async confirmImportChunk(id, index, digest) { await this.db.prepare("UPDATE voice_records SET value=json_set(value,?,?),updated=? WHERE owner=? AND kind='imports' AND id=? AND json_extract(value,'$.state')='uploading'").bind(`$.chunks.\"${index}\"`, digest, Date.now(), this.owner, id).run(); return this.get('imports', id); }
    async confirmImportPiece(id, index, piece) { await this.db.prepare("UPDATE voice_records SET value=json_set(value,?,1),updated=? WHERE owner=? AND kind='imports' AND id=? AND json_extract(value,'$.state')='uploading'").bind(`$.pieces.\"${index}\".\"${piece}\"`, Date.now(), this.owner, id).run(); return this.get('imports', id); }
    async removeImportParts(id) { await this.db.prepare("DELETE FROM voice_records WHERE owner=? AND kind='import-parts' AND id LIKE ?").bind(this.owner, id + ':%').run(); }
    key(kind, id) { return `${this.owner}/${kind}/${id}`; }
}
