/** serve.ts's createService: the pieces wired together (embedder service, QdrantAdapter, the proxy server) with no arra and no Qdrant. */
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { post } from './_helpers.ts';

const created: Array<{ name: string; spec: any }> = [];
const upserts: Array<{ name: string; points: any[] }> = [];
const clientOptions: unknown[] = [];
mock.module('@qdrant/js-client-rest', () => ({
  QdrantClient: class {
    constructor(options: unknown) { clientOptions.push(options); }
    async getCollection() { throw new Error('Not Found'); }
    async createCollection(name: string, spec: unknown) { created.push({ name, spec }); }
    async upsert(name: string, payload: { points: any[] }) { upserts.push({ name, points: payload.points }); }
  },
}));
const { createService } = await import('../serve.ts');

const embedCalls: any[] = [];
const embedder = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
  if (new URL(request.url).pathname !== '/embed') return new Response('', { status: 404 }); // no /info: the plugin probes
  const body = await request.json() as { texts: string[] };
  embedCalls.push(body);
  return Response.json({ embeddings: body.texts.map((t) => [t.length, 1, 1, 1]) });
} });
afterAll(() => embedder.stop(true));

describe('createService', () => {
  test('the first call asks the embedder for its dimension, creates the collection that size, then stores vectors it embedded', async () => {
    const handler = createService({ qdrantUrl: 'http://q.test:6333', embedEndpoint: `http://127.0.0.1:${embedder.port}`, collection: 'oracle_knowledge' });
    const res = await handler(post('http://plugin.test/vectors/add', { documents: [{ id: 'a', document: 'alpha', metadata: { type: 'note' } }] }));
    expect(await res.json()).toEqual({ ok: true, added: 1 });
    expect(embedCalls[0].texts).toEqual(['dimension probe']);          // beforeEnsure: resolveDimensions
    expect(created).toEqual([{ name: 'oracle_knowledge', spec: { vectors: { size: 4, distance: 'Cosine' } } }]);
    expect(upserts[0].points[0]).toMatchObject({ vector: [5, 1, 1, 1], payload: { _id: 'a', document: 'alpha', type: 'note' } });
    expect(clientOptions).toEqual([{ url: 'http://q.test:6333' }]);
  });

  test('x-arra-collection names the Qdrant collection', async () => {
    const handler = createService({ embedEndpoint: `http://127.0.0.1:${embedder.port}`, dimensions: 4, collection: 'oracle_knowledge' });
    await handler(post('http://plugin.test/vectors/add', { documents: [{ id: 'a', document: 'alpha', metadata: {} }] }, { 'x-arra-collection': 'bge-m3' }));
    expect(upserts.at(-1)!.name).toBe('bge-m3');
    expect(created.at(-1)!.name).toBe('bge-m3');
  });
});
