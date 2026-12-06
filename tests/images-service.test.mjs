import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ImageService} from '../lib/images/service.mjs';
import {OpenAIImageProvider,OpenAIProviderError} from '../lib/images/provider.mjs';
import {saveAsset} from '../lib/images/assets.mjs';

const KEY = ('sk-' + 'test-fixture-not-a-key'.repeat(3));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNkAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64');
const task = overrides => ({model: 'gpt-image-2.6-flare', prompt: 'A blue square', count: 1, ...overrides});
const deferred = () => {let resolve;const promise = new Promise(done => {resolve = done;});return {promise, resolve};};
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture() {
  const records = new Map(), objects = new Map(), locks = new Set(), calls = [], responses = new Map(), batches = new Map(), files = new Map();
  const recordKey = (owner, kind, id) => JSON.stringify([owner, kind, id]);
  let sequence = 0;
  const provider = {
    listModels: async () => ['gpt-image-2.6-flare', 'gpt-image-2.5-flare'],
    upload: async () => 'file-ref',
    submitBackground: async (t, assets, {requestId}) => {
      calls.push({method: 'submitBackground', requestId, t, assets});
      const value = {id: 'resp_' + (++sequence), status: 'in_progress', output: []};responses.set(value.id, value);return value;
    },
    getResponse: async id => {calls.push({method: 'getResponse', id});return structuredClone(responses.get(id));},
    cancelResponse: async id => {calls.push({method: 'cancelResponse', id});return {id, status: 'cancelled', output: []};},
    generateDirect: async (t, assets, {requestId}) => {calls.push({method: 'generateDirect', requestId, t, assets});return {outputs: [{bytes: PNG, mime: 'image/png'}], usage: {input_tokens_details: {text_tokens: 5, image_tokens: 0}, output_tokens: 100}};},
    submitBatch: async entries => {const id = 'batch_' + (++sequence);calls.push({method: 'submitBatch', id, entries});const result = {id, status: 'validating'};batches.set(id, result);return result;},
    getBatch: async id => {calls.push({method: 'getBatch', id});return structuredClone(batches.get(id));},
    getFileContent: async (id, {onEntry} = {}) => {for (const entry of files.get(id) || []) await onEntry(entry);},
    cancelBatch: async id => {calls.push({method: 'cancelBatch', id});return {id, status: 'cancelling'};},
  };
  function store(owner = 'owner') {
    return {
      owner, key: (kind, id) => `${owner}/${kind}/${id}`,
      get: async (kind, id) => structuredClone(records.get(recordKey(owner, kind, id)) ?? null),
      put: async (kind, id, value) => {records.set(recordKey(owner, kind, id), structuredClone(value));return value;},
      list: async kind => [...records].filter(([key]) => {const [o, k] = JSON.parse(key);return o === owner && k === kind;}).map(([, value]) => structuredClone(value)).reverse(),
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
  const service = owner => new ImageService(store(owner), {OPENAI_API_KEY: KEY}, {providerFactory: key => {assert.equal(key, KEY);return provider;}});
  const submit = (s, tasks = [task()], overrides = {}) => s.submit({request_id: randomUUID(), mode: 'background', tasks, ...overrides});
  return {records, objects, calls, responses, batches, files, provider, store, service, submit, recordKey};
}

test('every job and its request are persisted before any provider submission', async () => {
  const f = fixture(), service = f.service(), requestId = randomUUID();
  const original = f.provider.submitBackground;
  f.provider.submitBackground = async (...args) => {
    const request = await service.store.get('image_requests', requestId);
    assert.equal(request.ids.length, 3);
    assert.ok((await Promise.all(request.ids.map(id => service.store.get('image_jobs', id)))).every(Boolean));
    return original(...args);
  };
  const result = await f.submit(service, [task({count: 2}), task({prompt: 'A red triangle'})], {request_id: requestId});
  assert.equal(result.jobs.length, 3);assert.ok(result.jobs.every(j => j.state === 'running'));
  assert.equal(f.calls.filter(c => c.method === 'submitBackground').length, 3);
  assert.equal(JSON.stringify(result).includes(KEY), false);
});

test('connection failures distinguish transport, credentials, permissions, quota and rate limits without exposing secrets',async()=>{
 const cases=[
  [{code:'provider_connection_error',status:0},502,/通信エラー/],
  [{code:'invalid_api_key',status:401},400,/認証エラー 401/],
  [{code:'provider_error',status:403},400,/権限エラー/],
  [{code:'missing_scope',status:401},400,/権限エラー/],
  [{code:'insufficient_quota',status:429},400,/クレジットまたは利用上限/],
  [{code:'rate_limit_exceeded',status:429},429,/受付制限 429/],
  [{code:'server_error',status:503},503,/提供元エラー/],
  [{code:'untrusted_'+KEY,status:400},502,/応答を取得できません/],
 ];
 for(const [metadata,status,pattern]of cases){
  const f=fixture(),s=f.service();f.provider.listModels=async()=>{throw Object.assign(new Error('upstream secret '+KEY),metadata);};
  await assert.rejects(s.connect(KEY),e=>e.status===status&&pattern.test(e.message)&&!e.message.includes(KEY));
  assert.equal(await s.store.get('image_secret','openai'),null);
  assert.equal(await s.store.get('image_connection','models'),null);
  assert.equal(f.calls.length,0);
 }
});

test('successful connection saves only encrypted credentials after the read-only model check',async()=>{
 const f=fixture(),s=new ImageService(f.store(),{IMAGE_SECRET_KEY:randomBytes(32).toString('base64')},{providerFactory:()=>f.provider});
 assert.deepEqual(await s.connect(KEY),{configured:true,models_listed:2});
 assert.ok((await s.store.get('image_secret','openai')).ciphertext);
 assert.deepEqual((await s.store.get('image_connection','models')).ids,['gpt-image-2.6-flare','gpt-image-2.5-flare']);
 assert.equal(JSON.stringify([...f.records]).includes(KEY),false);assert.equal(f.calls.length,0);
});

test('the same request replays stored jobs without charging again and changed input is refused', async () => {
  const f = fixture(), service = f.service(), input = {request_id: randomUUID(), mode: 'background', tasks: [task({count: 2})]};
  const first = await service.submit(input), second = await service.submit(input);
  assert.deepEqual(second.jobs, first.jobs);assert.equal(second.replayed, true);
  assert.equal(f.calls.filter(c => c.method === 'submitBackground').length, 2);
  await assert.rejects(service.submit({...input, tasks: [task({prompt: 'changed'})]}), /同じ受付ID/);
  assert.equal((await service.jobs()).length, 2);
});

test('requests from another owner cannot read, check or cancel original jobs', async () => {
  const f = fixture(), owner = f.service(), other = f.service('other');
  const {jobs: [job]} = await f.submit(owner), before = f.calls.length;
  assert.deepEqual(await other.jobs(), []);
  assert.deepEqual((await other.check([job.id])).jobs, []);
  assert.deepEqual((await other.cancel([job.id])).jobs, []);
  assert.equal(f.calls.length, before);
});

test('reserved cost of uncertain submission counts against future acceptance budget', async () => {
  const f = fixture(), service = f.service();
  await service.saveSettings({concurrency: 1, budget_usd: 0.2});
  f.provider.submitBackground = async () => {f.calls.push({method: 'submitBackground'});throw new Error('untrusted provider secret ' + KEY);};
  const {jobs: [job]} = await f.submit(service);
  assert.equal(job.state, 'unconfirmed');assert.ok((await service.usage()).reserved_usd > 0);
  assert.equal(JSON.stringify(job).includes(KEY), false);
  await assert.rejects(f.submit(service), /予算/);
  assert.equal(f.calls.length, 1);
});

test('rate limiting defers a job, requires waiting and never retries uncertain outcomes', async () => {
  const f = fixture(), service = f.service(), original = f.provider.submitBackground;
  f.provider.submitBackground = async () => {f.calls.push({method: 'limited'});throw Object.assign(new Error('limit'), {status: 429, retryAfter: 90});};
  const {jobs: [job]} = await f.submit(service);
  assert.equal(job.state, 'deferred');assert.equal(f.calls.length, 1);
  await assert.rejects(service.resume([job.id]), /待機時間/);
  const saved = await service.store.get('image_jobs', job.id);saved.retry_at = 0;await service.store.put('image_jobs', job.id, saved);
  f.provider.submitBackground = original;await service.resume([job.id]);
  assert.equal((await service.store.get('image_jobs', job.id)).state, 'running');
  const count = f.calls.length;await service.resume([job.id]);assert.equal(f.calls.length, count);
  saved.state = 'unconfirmed';await service.store.put('image_jobs', job.id, saved);
  await service.resume([job.id]);assert.equal(f.calls.length, count);
});

test('completed background results are owner-bound, stored once and retrievable on later checks', async () => {
  const f = fixture(), service = f.service(), {jobs: [job]} = await f.submit(service);
  f.responses.set(job.provider_id, {id: job.provider_id, status: 'completed', output: [{type: 'image_generation_call', status: 'completed', output_format: 'png', result: PNG.toString('base64'), revised_prompt: 'A blue square'}]});
  const first = await service.check([job.id]);assert.equal(first.jobs[0].state, 'completed');assert.equal(first.jobs[0].outputs.length, 1);
  assert.deepEqual([...f.objects.values()][0], PNG);assert.match([...f.objects.keys()][0], /^owner\/image-results\//);
  const count = f.calls.length;await service.check([job.id]);assert.equal(f.calls.length, count);
  assert.ok(first.jobs[0].outputs[0].url.startsWith('/api/images/jobs/'));assert.equal(first.jobs[0].cost_is_estimate, true);
});

test('provider query failures preserve the job ID and cannot leak provider messages', async () => {
  const f = fixture(), service = f.service(), {jobs: [job]} = await f.submit(service);
  f.provider.getResponse = async () => {throw Object.assign(new Error(KEY), {status: 404});};
  const result = await service.check([job.id]);
  assert.equal(result.jobs[0].provider_id, job.provider_id);assert.equal(result.jobs[0].state, 'running');
  assert.match(result.jobs[0].error, /保持期限/);assert.equal(JSON.stringify(result).includes(KEY), false);
});

test('direct generation stores its image output and includes token-derived costs when available', async () => {
  const f = fixture(), service = f.service(), {jobs: [job]} = await f.submit(service, [task()], {mode: 'direct'});
  assert.equal(job.state, 'completed');assert.equal(job.outputs.length, 1);assert.ok(job.cost_usd > 0);
  assert.equal(f.calls.filter(c => c.method === 'generateDirect').length, 1);
});

test('direct GIF and SVG complete through the provider without enabling streaming', async () => {
  for (const [format, mime, output] of [
    ['gif', 'image/gif', Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')],
    ['svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')],
  ]) {
    const f = fixture(), requests = [];
    const provider = new OpenAIImageProvider(KEY, {fetchImpl: async (url, options) => {
      requests.push({url, body: JSON.parse(options.body)});
      return Response.json({output_format: format, data: [{b64_json: output.toString('base64')}]});
    }});
    const service = new ImageService(f.store(), {OPENAI_API_KEY: KEY}, {providerFactory: () => provider});
    const {jobs: [job]} = await f.submit(service, [task({output_format: format})], {mode: 'direct'});
    assert.equal(job.state, 'completed');assert.equal(job.outputs[0].mime, mime);
    assert.equal(requests.length, 1);assert.ok(requests[0].url.endsWith('/images/generations'));
    assert.equal(requests[0].body.stream, undefined);assert.equal(requests[0].body.partial_images, undefined);
    assert.deepEqual([...f.objects.values()][0], output);
  }
});

test('reference uploads serialize across services, deduplicate and keep owner/key caches separate', async () => {
  const f = fixture(), ownerStore = f.store(), otherStore = f.store('other');
  const asset = await saveAsset(ownerStore, {bytes: PNG, mime: 'image/png', name: 'reference.png'});
  await otherStore.put('image_assets', asset.id, await ownerStore.get('image_assets', asset.id));
  await otherStore.bucket.put(otherStore.key('image-inputs', asset.id), PNG);
  let active = 0, peak = 0, uploads = 0;
  f.provider.upload = async bytes => {
    active++;peak = Math.max(peak, active);const number = ++uploads;
    assert.deepEqual(bytes, PNG);await tick();active--;return 'file-' + number;
  };
  const services = [f.service(), f.service(), f.service('other'), new ImageService(ownerStore, {OPENAI_API_KEY: KEY + '_different'})];
  const results = await Promise.all(services.map(service => service.inputAssets({reference_ids: [asset.id]}, f.provider)));
  assert.equal(peak, 1);assert.equal(uploads, 3);
  assert.equal(results[0].references[0].provider_file_id, results[1].references[0].provider_file_id);
  assert.notEqual(results[0].references[0].provider_file_id, results[2].references[0].provider_file_id);
  assert.notEqual(results[0].references[0].provider_file_id, results[3].references[0].provider_file_id);
});

test('a failed reference upload releases the isolate queue for the next request', async () => {
  const f = fixture(), service = f.service();
  const asset = await saveAsset(service.store, {bytes: PNG, mime: 'image/png', name: 'reference.png'});
  let calls = 0;f.provider.upload = async () => {if (++calls === 1) throw new Error('failed upload');return 'file-recovered';};
  const results = await Promise.allSettled([service.inputAssets({reference_ids: [asset.id]}, f.provider), service.inputAssets({reference_ids: [asset.id]}, f.provider)]);
  assert.equal(results[0].status, 'rejected');assert.equal(results[1].status, 'fulfilled');
  assert.equal(results[1].value.references[0].provider_file_id, 'file-recovered');assert.equal(calls, 2);
});

test('batch imports recover successful and failed entries while ignoring unknown owner IDs', async () => {
  const f = fixture(), service = f.service();
  const {jobs} = await f.submit(service, [task({model: 'gpt-image-2.5-flare', count: 2})], {mode: 'batch'});
  assert.equal(jobs[0].provider_id, jobs[1].provider_id);
  f.batches.set(jobs[0].provider_id, {id: jobs[0].provider_id, status: 'completed', output_file_id: 'file-output', error_file_id: 'file-errors'});
  f.files.set('file-output', [{custom_id: jobs[0].id, status: 'completed', outputs: [{bytes: PNG, mime: 'image/png'}]}, {custom_id: randomUUID(), status: 'completed', outputs: [{bytes: PNG, mime: 'image/png'}]}]);
  f.files.set('file-errors', [{custom_id: jobs[1].id, status: 'failed', error: KEY}]);
  const result = await service.check(jobs.map(j => j.id));
  assert.equal(result.jobs[0].state, 'completed');assert.equal(result.jobs[1].state, 'failed');assert.equal(f.objects.size, 1);
  assert.equal(JSON.stringify(result).includes(KEY), false);
  assert.equal((await service.store.get('image_batches', jobs[0].provider_id)).imported, true);
  const calls = f.calls.length;await service.check(jobs.map(j => j.id));assert.equal(f.calls.length, calls);
});

test('a queued job cancelled before its dispatch claim is never sent to the provider', async () => {
  const f = fixture(), service = f.service(), entered = deferred(), release = deferred();
  const original = service.claimJob.bind(service);
  service.claimJob = async id => {entered.resolve();await release.promise;return original(id);};
  const submission = f.submit(service);
  await entered.promise;
  const [job] = await service.jobs();
  try {await service.cancel([job.id]);} finally {release.resolve();}
  await submission;
  assert.equal(f.calls.filter(c => c.method === 'submitBackground').length, 0);
  assert.equal((await service.store.get('image_jobs', job.id)).state, 'cancelled');
});

test('a partial batch cancellation cannot silently cancel other unselected jobs', async () => {
  const f = fixture(), service = f.service();
  const {jobs} = await f.submit(service, [task({model: 'gpt-image-2.5-flare', count: 2})], {mode: 'batch'});
  await assert.rejects(service.cancel([jobs[0].id]));
  assert.equal(f.calls.some(c => c.method === 'cancelBatch'), false);
  assert.ok((await service.jobs()).every(j => j.state === 'running'));
});

test('a resumed queued job is claimed only once even when two callers observed it', async () => {
  const f = fixture(), service = f.service();
  const id = randomUUID(), base = {id, request_id: randomUUID(), mode: 'background', task: {...task(), reference_ids: [], mask_id: null, markup_id: null}, state: 'queued', created_at: new Date().toISOString(), estimated_cost_usd: 0.1, outputs: []};
  await service.store.put('image_jobs', id, base);
  await service.resume([id]);await service.startOne(base, f.provider);
  assert.equal(f.calls.filter(c => c.method === 'submitBackground').length, 1);
});

test('stale submissions become uncertain, retain budget and are not automatically resumed', async () => {
  const f = fixture(), service = f.service(), id = randomUUID();
  await service.store.put('image_jobs', id, {id, request_id: randomUUID(), mode: 'background', task: task(), state: 'submitting', created_at: new Date(Date.now() - 11 * 60 * 1000).toISOString(), estimated_cost_usd: 0.1, outputs: []});
  const [job] = await service.jobs();assert.equal(job.state, 'unconfirmed');assert.equal((await service.usage()).reserved_usd, 0.1);
  await service.resume([id]);assert.equal(f.calls.length, 0);
});

test('an old in-progress result cannot overwrite a completed image or its saved output', async () => {
  const f = fixture(), service = f.service(), {jobs: [publicJob]} = await f.submit(service, [task()], {mode: 'direct'});
  const stale = await service.store.get('image_jobs', publicJob.id);
  await service.applyResult(stale, {state: 'running', outputs: []});
  const saved = await service.store.get('image_jobs', publicJob.id);
  assert.equal(saved.state, 'completed');assert.equal(saved.outputs.length, 1);assert.equal(f.objects.size, 1);
});

function sqliteStore(owner = 'owner') {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE voice_records(owner TEXT,kind TEXT,id TEXT,value TEXT,updated INTEGER,PRIMARY KEY(owner,kind,id))');
  const objects = new Map(), locks = new Set();let batchCalls = 0;
  const db = {
    prepare(query) {
      const prepared = sql.prepare(query);
      return {bind(...params) {
        return {first: async () => prepared.get(...params) || null, all: async () => ({results: prepared.all(...params)}), run: async () => ({meta: {changes: Number(prepared.run(...params).changes)}})};
      }};
    },
    async batch(statements) {
      batchCalls++;sql.exec('BEGIN');
      try {const results = [];for (const statement of statements) results.push(await statement.run());sql.exec('COMMIT');return results;}
      catch (error) {sql.exec('ROLLBACK');throw error;}
    },
  };
  const store = {
    db, owner, key: (kind, id) => `${owner}/${kind}/${id}`,
    async get(kind, id) {const row = sql.prepare('SELECT value FROM voice_records WHERE owner=? AND kind=? AND id=?').get(owner, kind, id);return row ? JSON.parse(row.value) : null;},
    async put(kind, id, value) {sql.prepare('INSERT INTO voice_records VALUES(?,?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET value=excluded.value,updated=excluded.updated').run(owner, kind, id, JSON.stringify(value), Date.now());return value;},
    async list(kind) {return sql.prepare('SELECT value FROM voice_records WHERE owner=? AND kind=? ORDER BY updated DESC LIMIT 500').all(owner, kind).map(r => JSON.parse(r.value));},
    async scopedLock(scope) {if (locks.has(scope)) throw new Error('busy');locks.add(scope);return scope;},
    async scopedUnlock(scope) {locks.delete(scope);},
    bucket: {put: async (key, bytes) => objects.set(key, Buffer.from(bytes))},
  };
  return {store, sql, get batchCalls() {return batchCalls;}};
}

test('production SQL accounting includes history beyond 500 rows and excludes other owners', async () => {
  const f = fixture(), sql = sqliteStore(), service = new ImageService(sql.store, {OPENAI_API_KEY: KEY}, {providerFactory: () => f.provider});
  try {
    const make = (state, cost, extra = {}) => ({state, created_at: new Date().toISOString(), cost_usd: cost, estimated_cost_usd: 0.5, ...extra});
    for (let n = 0; n < 600; n++) await sql.store.put('image_jobs', String(n), make('completed', 0.01));
    sql.sql.prepare('INSERT INTO voice_records VALUES(?,?,?,?,?)').run('other', 'image_jobs', 'other', JSON.stringify(make('completed', 100)), Date.now());
    await sql.store.put('image_jobs', 'cancelled-accepted', make('cancelled', null, {provider_id: 'resp_accepted'}));
    await sql.store.put('image_jobs', 'failed-not-accepted', make('failed', null));
    await sql.store.put('image_jobs', 'pending', make('unconfirmed', null, {estimated_cost_usd: 0.2}));
    await service.saveSettings({concurrency: 3, budget_usd: 10});
    assert.equal((await sql.store.list('image_jobs')).length, 500);
    const usage = await service.usage();
    assert.ok(Math.abs(usage.month_usd - 6.5) < 1e-8);assert.ok(Math.abs(usage.today_usd - 6.5) < 1e-8);
    assert.equal(usage.reserved_usd, 0.2);assert.ok(Math.abs(usage.budget_remaining_usd - 3.3) < 1e-8);assert.equal(usage.estimated, true);
  } finally {sql.sql.close();}
});

test('production acceptance uses one atomic D1 batch before billed requests', async () => {
  const f = fixture(), sql = sqliteStore(), service = new ImageService(sql.store, {OPENAI_API_KEY: KEY}, {providerFactory: () => f.provider});
  const requestId = randomUUID(), original = f.provider.submitBackground;
  f.provider.submitBackground = async (...args) => {
    const request = await sql.store.get('image_requests', requestId);assert.equal(request.ids.length, 2);assert.equal((await sql.store.list('image_jobs')).length, 2);
    return original(...args);
  };
  try {
    await service.submit({request_id: requestId, mode: 'background', tasks: [task({count: 2})]});
    assert.equal(sql.batchCalls, 1);assert.equal(f.calls.filter(c => c.method === 'submitBackground').length, 2);
  } finally {sql.sql.close();}
});

test('a failed atomic acceptance does not leave chargeable orphan jobs', async () => {
  const f = fixture(), sql = sqliteStore(), service = new ImageService(sql.store, {OPENAI_API_KEY: KEY}, {providerFactory: () => f.provider});
  const original = sql.store.db.batch;
  sql.store.db.batch = async statements => original([...statements, {run: async () => {throw new Error('simulated commit failure');}}]);
  try {
    await assert.rejects(service.submit({request_id: randomUUID(), mode: 'background', tasks: [task({count: 2})]}));
    assert.deepEqual(await sql.store.list('image_jobs'), []);assert.deepEqual(await sql.store.list('image_requests'), []);assert.equal(f.calls.length, 0);
  } finally {sql.sql.close();}
});

test('GIF failures surface only safe provider clues and quota is not retried',async()=>{
 for(const [code,status,wanted] of [['insufficient_quota',429,/クレジット/],['permission_denied',403,/利用権限/],['unknown-'+KEY,400,/HTTP 400/]]){
  const f=fixture(),s=f.service();
  f.provider.generateDirect=async()=>{throw Object.assign(new OpenAIProviderError(code,{status}),{message:KEY});};
  const {jobs:[j]}=await f.submit(s,[task({output_format:'gif'})],{mode:'direct'});
  assert.equal(j.state,'failed');assert.equal(j.retry_at,null);assert.match(j.error,wanted);
  assert.equal(JSON.stringify(j).includes(KEY),false);
 }
});
