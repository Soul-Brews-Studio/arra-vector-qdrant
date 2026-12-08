/**
 * The vector-proxy-v1 server (arra src/vector/proxy-protocol.ts, src/vector/proxy-server.ts) over one adapter family.
 * Same routes, same JSON and the same statuses as arra's own `createVectorProxyServer`; tests/arra-parity.test.ts
 * holds that when ARRA_SRC points at an arra checkout. Plain `fetch(Request)` so Bun.serve and the tests both use it.
 *
 *   GET /health  POST /vectors/add  POST /vectors/query  GET /vectors/stats  GET /vectors/export  DELETE /vectors/collection
 *
 * The protocol carries no collection. The collection comes from the `x-arra-collection` header when a caller sends one
 * and from `defaultCollection` (the plugin's `collection` setting) when it does not.
 */
import type { VectorDocument, VectorStoreAdapter } from './types.ts';

export const PROTOCOL = 'vector-proxy-v1';
export const COLLECTION_HEADER = 'x-arra-collection';

export interface ProxyServerOptions {
  /** The engine's name: what `/health` answers as `name`. */
  engine: string;
  defaultCollection: string;
  version?: string;
  /** One adapter per collection, built the first time a request names it. */
  create(collection: string): VectorStoreAdapter;
  /** Runs after `connect()` and before `ensureCollection()` (an embedder asks its service for its dimension here). */
  beforeEnsure?(store: VectorStoreAdapter): Promise<void>;
}

interface State { store: VectorStoreAdapter; ready: boolean; error?: string }

const json = (body: unknown, status = 200) => Response.json(body, { status });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createProxyHandler(options: ProxyServerOptions): (request: Request) => Promise<Response> {
  const states = new Map<string, State>();
  const stateFor = (collection: string): State => {
    let state = states.get(collection);
    if (!state) { state = { store: options.create(collection), ready: false }; states.set(collection, state); }
    return state;
  };
  async function ready(state: State): Promise<VectorStoreAdapter> {
    if (state.ready) return state.store;
    await state.store.connect();
    await options.beforeEnsure?.(state.store);
    await state.store.ensureCollection();
    state.ready = true; state.error = undefined;
    return state.store;
  }

  return async (request) => {
    const url = new URL(request.url);
    const collection = request.headers.get(COLLECTION_HEADER) ?? options.defaultCollection;
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(collection)) return json({ error: `invalid ${COLLECTION_HEADER}` }, 400);
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /health') {
      const state = states.get(collection);
      return json({
        status: state?.error ? 'degraded' : 'ok', name: options.engine, version: options.version ?? 'dev', protocol: PROTOCOL,
        collection, ready: state?.ready ?? false, ...(state?.error ? { error: state.error } : {}),
      });
    }
    if (!['POST /vectors/add', 'POST /vectors/query', 'GET /vectors/stats', 'GET /vectors/export', 'DELETE /vectors/collection'].includes(route)) {
      return json({ error: 'not found' }, 404);
    }
    const body = request.method === 'POST' ? await request.json().catch(() => undefined) as Record<string, unknown> | undefined : undefined;
    let state: State | undefined;
    try {
      state = stateFor(collection); // building the adapter can fail (a missing credential): that is this request's 500, and the next one tries again
      switch (route) {
        case 'POST /vectors/add': {
          const documents = validDocuments(body?.documents);
          if (!documents) return json({ error: 'documents must be an array' }, 400);
          await (await ready(state)).addDocuments(documents);
          return json({ ok: true, added: documents.length });
        }
        case 'POST /vectors/query': {
          if (!body || typeof body.text !== 'string') return json({ error: 'text is required' }, 400);
          const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0 ? Math.floor(body.limit) : 10;
          return json(await (await ready(state)).query(body.text, limit, body.where as Record<string, unknown> | undefined));
        }
        case 'GET /vectors/stats': {
          const info = await (await ready(state)).getCollectionInfo();
          return json({ count: typeof info.count === 'number' && Number.isFinite(info.count) && info.count >= 0 ? Math.floor(info.count) : 0, name: info.name || collection });
        }
        case 'GET /vectors/export': {
          const store = await ready(state);
          if (!store.getAllEmbeddings) return json({ error: 'Vector export is not supported by this adapter' }, 501);
          return json(await store.getAllEmbeddings(exportLimit(url.searchParams.get('limit'))));
        }
        default: {
          await (await ready(state)).deleteCollection();
          state.ready = false;
          return json({ ok: true });
        }
      }
    } catch (error) {
      if (state) state.error = message(error);
      // Same as arra's server today: its `.onError` is registered after its routes, so Elysia never runs it and a thrown
      // error is a 500 whose body is the bare message (arra src/vector/proxy-server.ts:77-80).
      return new Response(message(error), { status: 500 });
    }
  };
}

function validDocuments(value: unknown): VectorDocument[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((doc) => doc && typeof doc === 'object' && typeof doc.id === 'string' && typeof doc.document === 'string') ? value as VectorDocument[] : null;
}

function exportLimit(raw: string | null): number | undefined {
  const parsed = raw && raw.trim() ? Number(raw) : undefined;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}
