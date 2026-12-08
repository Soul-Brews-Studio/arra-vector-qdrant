/** The vector-proxy-v1 server: every route, its statuses, the per-collection stores, and what a failing store does to /health. */
import { describe, expect, test } from 'bun:test';
import { createProxyHandler } from '../src/proxy-server.ts';
import { FakeStore, post } from './_helpers.ts';

const BASE = 'http://plugin.test';
function service(failOn?: string) {
  const stores = new Map<string, FakeStore>();
  const handler = createProxyHandler({
    engine: 'fake', defaultCollection: 'oracle_knowledge', version: '9.9.9',
    create: (collection) => { const store = new FakeStore(collection, failOn); stores.set(collection, store); return store; },
  });
  return { handler, stores };
}
const get = (path: string, headers: Record<string, string> = {}) => new Request(BASE + path, { headers });
const del = (path: string) => new Request(BASE + path, { method: 'DELETE' });

describe('vector-proxy-v1 routes', () => {
  test('GET /health answers before any store exists, with the protocol and the collection', async () => {
    const { handler, stores } = service();
    const res = await handler(get('/health'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', name: 'fake', version: '9.9.9', protocol: 'vector-proxy-v1', collection: 'oracle_knowledge', ready: false });
    expect(stores.size).toBe(0);
  });

  test('add, query, stats and delete run connect then ensureCollection once, then the call', async () => {
    const { handler, stores } = service();
    const docs = [{ id: 'a', document: 'alpha', metadata: { type: 'note' } }, { id: 'b', document: 'beta', metadata: {}, vector: [1, 2, 3] }];
    expect(await (await handler(post(`${BASE}/vectors/add`, { documents: docs }))).json()).toEqual({ ok: true, added: 2 });
    expect(await (await handler(post(`${BASE}/vectors/query`, { text: 'hi', limit: 1, where: { type: 'note' } }))).json())
      .toEqual({ ids: ['a'], documents: ['hi'], distances: [0.5], metadatas: [{ type: 'note' }] });
    expect(await (await handler(get('/vectors/stats'))).json()).toEqual({ count: 2, name: 'oracle_knowledge' });
    expect(await (await handler(del('/vectors/collection'))).json()).toEqual({ ok: true });
    expect(stores.get('oracle_knowledge')!.calls).toEqual(['connect', 'ensureCollection', 'addDocuments', 'query', 'getCollectionInfo', 'deleteCollection']);
    // after a delete the next call prepares the store again
    await handler(post(`${BASE}/vectors/add`, { documents: docs }));
    expect(stores.get('oracle_knowledge')!.calls.slice(-3)).toEqual(['connect', 'ensureCollection', 'addDocuments']);
  });

  test('the query limit defaults to 10 and floors; a bad body is a 400 that names the field', async () => {
    const { handler, stores } = service();
    await handler(post(`${BASE}/vectors/add`, { documents: Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, document: 'x', metadata: {} })) }));
    expect(((await (await handler(post(`${BASE}/vectors/query`, { text: 'x' }))).json()) as any).ids).toHaveLength(10);
    expect(((await (await handler(post(`${BASE}/vectors/query`, { text: 'x', limit: 2.9 }))).json()) as any).ids).toHaveLength(2);
    expect(((await (await handler(post(`${BASE}/vectors/query`, { text: 'x', limit: -1 }))).json()) as any).ids).toHaveLength(10);
    for (const [path, body, error] of [
      ['/vectors/add', { documents: 'nope' }, 'documents must be an array'],
      ['/vectors/add', { documents: [{ id: 1, document: 'x' }] }, 'documents must be an array'],
      ['/vectors/query', {}, 'text is required'],
      ['/vectors/query', { text: 5 }, 'text is required'],
    ] as const) {
      const res = await handler(post(BASE + path, body));
      expect([res.status, await res.json()]).toEqual([400, { error }]);
    }
    expect(stores.get('oracle_knowledge')!.calls.filter((c) => c === 'connect')).toHaveLength(1);
  });

  test('GET /vectors/export is 501 for a store without getAllEmbeddings and passes ?limit to one that has it', async () => {
    const { handler } = service();
    const res = await handler(get('/vectors/export'));
    expect([res.status, await res.json()]).toEqual([501, { error: 'Vector export is not supported by this adapter' }]);
    const seen: Array<number | undefined> = [];
    const exporting = createProxyHandler({
      engine: 'fake', defaultCollection: 'c',
      create: (collection) => Object.assign(new FakeStore(collection), { getAllEmbeddings: async (limit?: number) => { seen.push(limit); return { ids: ['a'], embeddings: [[1]], metadatas: [{}] }; } }),
    });
    expect(await (await exporting(get('/vectors/export?limit=5.5'))).json()).toEqual({ ids: ['a'], embeddings: [[1]], metadatas: [{}] });
    await exporting(get('/vectors/export?limit=abc'));
    await exporting(get('/vectors/export'));
    expect(seen).toEqual([5, undefined, undefined]);
  });

  test('a failing store is a 500 with its message, and /health says degraded until a call succeeds', async () => {
    const { handler } = service('addDocuments');
    const res = await handler(post(`${BASE}/vectors/add`, { documents: [{ id: 'a', document: 'x', metadata: {} }] }));
    expect([res.status, await res.text()]).toEqual([500, 'addDocuments failed']); // as arra's server: the bare message
    expect(await (await handler(get('/health'))).json()).toMatchObject({ status: 'degraded', error: 'addDocuments failed', ready: true });
    const { handler: healthy } = service();
    await healthy(get('/vectors/stats'));
    expect(await (await healthy(get('/health'))).json()).toMatchObject({ status: 'ok', ready: true });
  });

  test('an adapter that cannot be built (a missing credential) is that request\'s 500 with the reason, and the next request tries again', async () => {
    let attempts = 0;
    const handler = createProxyHandler({ engine: 'fake', defaultCollection: 'c', create: (c) => { if (++attempts === 1) throw new Error('CLOUDFLARE_API_TOKEN required'); return new FakeStore(c); } });
    const first = await handler(get('/vectors/stats'));
    expect([first.status, await first.text()]).toEqual([500, 'CLOUDFLARE_API_TOKEN required']);
    expect(await (await handler(get('/vectors/stats'))).json()).toEqual({ count: 0, name: 'c' });
    expect(attempts).toBe(2);
  });

  test('x-arra-collection picks the store: one adapter per collection, the default when absent, a bad name refused', async () => {
    const { handler, stores } = service();
    await handler(get('/vectors/stats', { 'x-arra-collection': 'bge-m3' }));
    await handler(get('/vectors/stats', { 'x-arra-collection': 'qwen3' }));
    await handler(get('/vectors/stats'));
    expect([...stores.keys()]).toEqual(['bge-m3', 'qwen3', 'oracle_knowledge']);
    expect(await (await handler(get('/vectors/stats', { 'x-arra-collection': 'bge-m3' }))).json()).toEqual({ count: 0, name: 'bge-m3' });
    const bad = await handler(get('/vectors/stats', { 'x-arra-collection': '../etc' }));
    expect([bad.status, await bad.json()]).toEqual([400, { error: 'invalid x-arra-collection' }]);
  });

  test('beforeEnsure runs between connect and ensureCollection; an unknown route is a 404', async () => {
    const order: string[] = [];
    const handler = createProxyHandler({
      engine: 'fake', defaultCollection: 'c', create: (c) => { const s = new FakeStore(c); const ensure = s.ensureCollection.bind(s); s.connect = async () => { order.push('connect'); }; s.ensureCollection = async () => { order.push('ensure'); await ensure(); }; return s; },
      beforeEnsure: async () => { order.push('before'); },
    });
    await handler(get('/vectors/stats'));
    expect(order).toEqual(['connect', 'before', 'ensure']);
    expect((await handler(get('/vectors/nope'))).status).toBe(404);
    expect((await handler(post(`${BASE}/health`, {}))).status).toBe(404);
  });
});
