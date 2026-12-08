/**
 * Through arra's real loader and factory (ARRA_SRC): `adapter: "qdrant"` resolves to this plugin's engine when the plugin
 * is loaded. Phase A (core still has its own qdrant): the loader refuses our name, core's built-in wins. Phase B is
 * simulated by taking "qdrant" off arra's built-in list for the test; PHASE-B.md says what that edit is in core.
 */
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../serve.ts';
import { ARRA_SRC, arra } from './_arra.ts';

const root = join(import.meta.dir, '..');
const NAME = 'arra-vector-qdrant';
const PREFIX = `/api/plugins/${NAME}/server`;

// A Qdrant that lives in memory: the unchanged QdrantAdapter runs against it.
const points = new Map<string, Map<string, any>>();
mock.module('@qdrant/js-client-rest', () => ({
  QdrantClient: class {
    async getCollection(name: string) { const c = points.get(name); if (!c) throw new Error('Not Found'); return { points_count: c.size }; }
    async createCollection(name: string) { points.set(name, new Map()); }
    async deleteCollection(name: string) { points.delete(name); }
    async upsert(name: string, { points: batch }: any) { for (const p of batch) points.get(name)!.set(p.id, p); }
    async search(name: string, { limit, vector }: any) {
      const score = (p: any) => p.vector.reduce((sum: number, n: number, i: number) => sum + n * vector[i], 0);
      return [...points.get(name)!.values()].sort((a, b) => score(b) - score(a)).slice(0, limit).map((p) => ({ id: p.id, score: score(p) / 100, payload: p.payload }));
    }
  },
}));

describe.skipIf(!ARRA_SRC)('arra loads the plugin and the factory resolves adapter "qdrant"', () => {
  let plugins: string;
  let embedder: ReturnType<typeof Bun.serve>;
  let host: ReturnType<typeof Bun.serve>;
  const builtin: string[] = [];
  let names: any;

  beforeAll(async () => {
    plugins = mkdtempSync(join(tmpdir(), 'arra-vq-plugins-'));
    cpSync(root, join(plugins, NAME), { recursive: true, filter: (src) => !/node_modules|\.git(\/|$)/.test(src) });
    names = await arra('vector/engine-names.ts');
    builtin.push(...names.BUILTIN_VECTOR_ENGINES);
    // the embedding service the engine uses: the embedder contract, one vector per text
    embedder = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      if (new URL(request.url).pathname !== '/embed') return new Response('', { status: 404 }); // no /info: the plugin probes with one text
      const { texts } = await request.json() as { texts: string[] };
      return Response.json({ embeddings: texts.map((t) => [t.length, t.includes('alpha') ? 5 : 1, 1]) });
    } });
    // arra's server forwards /api/plugins/<name>/server/* to the plugin's own server: do the same, in this process
    const service = createService({ qdrantUrl: 'http://qdrant.test:6333', embedEndpoint: `http://127.0.0.1:${embedder.port}`, collection: 'oracle_knowledge' });
    host = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => {
      const url = new URL(request.url);
      return url.pathname.startsWith(PREFIX) ? service(new Request(`${url.origin}${url.pathname.slice(PREFIX.length)}${url.search}`, request)) : new Response('not found', { status: 404 });
    } });
  });
  afterEach(async () => {
    names.BUILTIN_VECTOR_ENGINES.splice(0, names.BUILTIN_VECTOR_ENGINES.length, ...builtin);
    const registry = await arra('vector/engine-registry.ts');
    for (const engine of registry.listVectorEngines()) registry.unregisterVectorEngine(engine.name);
  });
  afterAll(() => { embedder?.stop(true); host?.stop(true); if (plugins) rmSync(plugins, { recursive: true, force: true }); });

  async function load(warnings: string[] = []) {
    const { loadUnifiedPlugins } = await arra('plugins/unified-loader.ts');
    const { syncPluginVectorEngines } = await arra('plugins/vector-engine-registration.ts');
    const runtime = await loadUnifiedPlugins({ dirs: [plugins], warn: (m: string) => warnings.push(m) });
    return { runtime, sync: () => syncPluginVectorEngines(runtime.vectorEngines, { baseUrl: `http://127.0.0.1:${host.port}` }) };
  }

  test('today (core keeps its own qdrant): the loader refuses our name, the plugin does not load and core\'s adapter serves "qdrant"', async () => {
    const warnings: string[] = [];
    const { runtime } = await load(warnings);
    expect(runtime.pluginCount).toBe(0);
    expect(warnings.join('\n')).toContain('vectorEngines.qdrant is a built-in engine name');
    const { createVectorStore } = await arra('vector/factory.ts');
    const { QdrantAdapter } = await arra('vector/adapters/qdrant.ts');
    expect(createVectorStore({ type: 'qdrant', collectionName: 'docs', embeddingProvider: 'ollama' })).toBeInstanceOf(QdrantAdapter);
    const { registerVectorEngine } = await arra('vector/engine-registry.ts');
    expect(() => registerVectorEngine({ name: 'qdrant', plugin: NAME, create: () => { throw new Error('unused'); } })).toThrow('is built in');
  });

  test('once core stops claiming the name: the plugin loads, registers "qdrant", and the factory builds the plugin\'s engine', async () => {
    names.BUILTIN_VECTOR_ENGINES.splice(names.BUILTIN_VECTOR_ENGINES.indexOf('qdrant'), 1); // phase B, step 1
    const { runtime, sync } = await load();
    expect(runtime.pluginCount).toBe(1);
    expect(runtime.servers.map((s: any) => s.plugin)).toEqual([NAME]);
    expect(runtime.vectorEngines.map((e: any) => [e.plugin, e.engine.name, e.routePrefix])).toEqual([[NAME, 'qdrant', PREFIX]]);
    expect(sync()).toEqual({ registered: ['qdrant'], skipped: [], removed: [] });
    const { createVectorStore } = await arra('vector/factory.ts');
    const { getVectorEngine } = await arra('vector/engine-registry.ts');
    expect(getVectorEngine('qdrant').plugin).toBe(NAME);
    const store = createVectorStore({ type: 'qdrant', collectionName: 'docs' });
    expect(store.name).toBe('qdrant');
    expect((store as any).endpoint).toBe(`http://127.0.0.1:${host.port}${PREFIX}`);
    const { QdrantAdapter } = await arra('vector/adapters/qdrant.ts');
    expect(store).not.toBeInstanceOf(QdrantAdapter);
  });

  test('end to end: arra\'s proxy client, the plugin server, the unchanged QdrantAdapter, an in-memory Qdrant', async () => {
    names.BUILTIN_VECTOR_ENGINES.splice(names.BUILTIN_VECTOR_ENGINES.indexOf('qdrant'), 1);
    (await load()).sync();
    const { createVectorStore } = await arra('vector/factory.ts');
    const store = createVectorStore({ type: 'qdrant', collectionName: 'oracle_knowledge' });
    await store.connect(); // GET /health
    await store.addDocuments([
      { id: 'a', document: 'alpha note', metadata: { type: 'note' } },
      { id: 'b', document: 'beta', metadata: { type: 'principle' }, vector: [1, 1, 1] },
    ]);
    expect(await store.getStats()).toEqual({ count: 2 });
    const hits = await store.query('alpha query', 1);
    expect(hits.ids).toEqual(['a']);
    expect(hits.documents).toEqual(['alpha note']);
    expect(hits.metadatas).toEqual([{ type: 'note' }]);
    expect([...points.keys()]).toEqual(['oracle_knowledge']);
    await store.deleteCollection();
    expect(points.has('oracle_knowledge')).toBe(false);
  });

  // The plugin side takes x-arra-collection (tests/proxy-server.test.ts); arra's ProxyVectorAdapter does not send it yet: PHASE-B.md item 1.
  test.todo('a collection other than the default reaches the plugin (needs core to send the collection)');

  test('uninstall: a reload without the plugin unregisters the engine, and the factory falls back to the switch', async () => {
    names.BUILTIN_VECTOR_ENGINES.splice(names.BUILTIN_VECTOR_ENGINES.indexOf('qdrant'), 1);
    const { runtime, sync } = await load();
    sync();
    const registry = await arra('vector/engine-registry.ts');
    expect(registry.registeredVectorEngineNames()).toEqual(['qdrant']);
    rmSync(join(plugins, NAME), { recursive: true, force: true });
    await runtime.reload();
    const { syncPluginVectorEngines } = await arra('plugins/vector-engine-registration.ts');
    expect(syncPluginVectorEngines(runtime.vectorEngines).removed).toEqual(['qdrant']);
    expect(registry.registeredVectorEngineNames()).toEqual([]);
    cpSync(root, join(plugins, NAME), { recursive: true, filter: (src) => !/node_modules|\.git(\/|$)/.test(src) }); // for the next test
  });
});
