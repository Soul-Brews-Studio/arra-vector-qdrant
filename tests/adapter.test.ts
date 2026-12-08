/** QdrantAdapter, unchanged from arra-oracle-v3: its contract with a stubbed Qdrant client and embedder (no network). */
import { describe, expect, mock, test } from 'bun:test';
import { QdrantAdapter, qdrantPointId } from '../src/adapters/qdrant.ts';
import { FakeEmbedder } from './_helpers.ts';

function withClient(embedder = new FakeEmbedder(), overrides: Record<string, unknown> = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const client = {
    getCollection: async (name: string) => { calls.push(['getCollection', name]); return { points_count: 4 }; },
    createCollection: async (name: string, spec: unknown) => { calls.push(['createCollection', name, spec]); },
    deleteCollection: async (name: string) => { calls.push(['deleteCollection', name]); },
    upsert: async (name: string, payload: unknown) => { calls.push(['upsert', name, payload]); },
    search: async (name: string, request: unknown) => { calls.push(['search', name, request]); return PAYLOADS; },
    retrieve: async (name: string, request: unknown) => { calls.push(['retrieve', name, request]); return [{ vector: [1, 0, 0] }]; },
    ...overrides,
  };
  const adapter = new QdrantAdapter('docs', embedder);
  (adapter as any).client = client;
  return { adapter, calls, embedder };
}
const PAYLOADS = [
  { score: 0.9, payload: { _id: 'a', document: 'alpha', type: 'note' } },
  { score: 0.6, payload: { _id: 'b', document: 'beta', type: 'principle' } },
];

describe('QdrantAdapter', () => {
  test('qdrantPointId is a stable UUID, not a 32-bit integer hash', () => {
    const id = qdrantPointId('learning_2026-06-06_qdrant-parity');
    expect(id).toBe(qdrantPointId('learning_2026-06-06_qdrant-parity'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(qdrantPointId('x')).not.toBe(qdrantPointId('y'));
  });

  test('addDocuments honors doc.vector and embeds only the missing vectors', async () => {
    const { adapter, calls, embedder } = withClient();
    await adapter.addDocuments([
      { id: 'with-vector', document: 'already embedded', metadata: { type: 'learning' }, vector: [1, 2, 3] },
      { id: 'without-vector', document: 'needs embedding', metadata: { type: 'learning' } },
    ]);
    expect(embedder.calls).toEqual([{ texts: ['needs embedding'], type: 'passage' }]);
    const [, name, payload] = calls.find((c) => c[0] === 'upsert')!;
    expect(name).toBe('docs');
    const points = (payload as any).points;
    expect(points[0]).toEqual({ id: qdrantPointId('with-vector'), vector: [1, 2, 3], payload: { _id: 'with-vector', document: 'already embedded', type: 'learning' } });
    expect(points[1].vector).toEqual([9, 8, 7]);
  });

  test('addDocuments with nothing to add touches nothing, and a short embedder answer is an error', async () => {
    const { adapter, calls } = withClient();
    await adapter.addDocuments([]);
    expect(calls).toEqual([]);
    const short = withClient({ ...new FakeEmbedder(), name: 'short', dimensions: 3, embed: async () => [] } as any);
    await expect(short.adapter.addDocuments([{ id: 'x', document: 'x', metadata: {} }])).rejects.toThrow('Qdrant embedder returned 0 vectors for 1 documents');
  });

  test('ensureCollection creates a Cosine collection sized by the embedder only when it is missing', async () => {
    const present = withClient();
    await present.adapter.ensureCollection();
    expect(present.calls.map((c) => c[0])).toEqual(['getCollection']);
    const missing = withClient(new FakeEmbedder(768), { getCollection: async () => { throw new Error('Not Found'); } });
    await missing.adapter.ensureCollection();
    expect(missing.calls).toEqual([['createCollection', 'docs', { vectors: { size: 768, distance: 'Cosine' } }]]);
  });

  test('query embeds the text as a query, filters with must/match, answers distance = 1 - score and strips _id and document from metadata', async () => {
    const { adapter, calls, embedder } = withClient();
    const result = await adapter.query('hello', 2, { type: 'note' });
    expect(embedder.calls).toEqual([{ texts: ['hello'], type: 'query' }]);
    expect(calls[0]).toEqual(['search', 'docs', { vector: [9, 8, 7], limit: 2, with_payload: true, filter: { must: [{ key: 'type', match: { value: 'note' } }] } }]);
    expect(result).toEqual({ ids: ['a', 'b'], documents: ['alpha', 'beta'], distances: [expect.closeTo(0.1, 6), expect.closeTo(0.4, 6)], metadatas: [{ type: 'note' }, { type: 'principle' }] });
    await adapter.query('no filter');
    expect((calls.at(-1)![2] as any)).toEqual({ vector: [9, 8, 7], limit: 10, with_payload: true });
  });

  test('queryById retrieves the vector, searches for limit + 1 and leaves the source out; a missing id throws', async () => {
    const { adapter, calls } = withClient();
    const result = await adapter.queryById('a', 1);
    expect(calls[0]).toEqual(['retrieve', 'docs', { ids: [qdrantPointId('a')], with_vector: true }]);
    expect((calls[1][2] as any).limit).toBe(2);
    expect(result.ids).toEqual(['b']);
    const none = withClient(new FakeEmbedder(), { retrieve: async () => [] });
    await expect(none.adapter.queryById('ghost')).rejects.toThrow('No embedding found for document: ghost');
  });

  test('stats: the points count, 0 when the collection is missing or the client is not connected', async () => {
    const { adapter } = withClient();
    expect(await adapter.getStats()).toEqual({ count: 4 });
    expect(await adapter.getCollectionInfo()).toEqual({ count: 4, name: 'docs' });
    const missing = withClient(new FakeEmbedder(), { getCollection: async () => { throw new Error('gone'); } });
    expect(await missing.adapter.getStats()).toEqual({ count: 0 });
    expect(await new QdrantAdapter('docs', new FakeEmbedder()).getStats()).toEqual({ count: 0 });
  });

  test('deleteCollection swallows a Qdrant failure with a warning; every call before connect() throws', async () => {
    const { adapter } = withClient(new FakeEmbedder(), { deleteCollection: async () => { throw new Error('nope'); } });
    await adapter.deleteCollection();
    const cold = new QdrantAdapter('docs', new FakeEmbedder());
    for (const run of [() => cold.ensureCollection(), () => cold.deleteCollection(), () => cold.query('x'), () => cold.queryById('x'), () => cold.addDocuments([{ id: 'x', document: 'x', metadata: {} }])]) {
      await expect(run()).rejects.toThrow('Qdrant not connected');
    }
  });

  test('connect() builds the client from the url and the key, and is idempotent', async () => {
    const built: unknown[] = [];
    mock.module('@qdrant/js-client-rest', () => ({ QdrantClient: class { constructor(options: unknown) { built.push(options); } } }));
    const adapter = new QdrantAdapter('docs', new FakeEmbedder(), { url: ' http://qdrant.test:6333 ', apiKey: 'k' });
    await adapter.connect();
    await adapter.connect();
    expect(built).toEqual([{ url: 'http://qdrant.test:6333', apiKey: 'k' }]);
    await adapter.close();
    await expect(adapter.query('x')).rejects.toThrow('not connected');
  });
});
