/**
 * arra-vector-qdrant: arra's Qdrant vector store, unchanged (src/adapters/qdrant.ts), served as a `vector-proxy-v1` plugin
 * server. arra's factory builds `adapter: "qdrant"` as a proxy to this server (plugin.json `vectorEngines`).
 *
 *   ARRA_PLUGIN_PORT=47911 bun serve.ts      # arra starts it itself from plugin.json `server`
 */
import { QdrantAdapter } from './src/adapters/qdrant.ts';
import { RemoteEmbedder } from './src/embedder.ts';
import { createProxyHandler } from './src/proxy-server.ts';
import { loadSettings, type Settings } from './src/settings.ts';

export function createService(settings: Settings, version = 'dev') {
  if (!settings.embedEndpoint) {
    throw new Error('arra-vector-qdrant needs config.embedEndpoint (an embedder-contract service, for example the arra-embed-chippy plugin) or ARRA_EMBED_ENDPOINT');
  }
  const embedder = new RemoteEmbedder({ endpoint: settings.embedEndpoint, model: settings.embedModel, dimensions: settings.dimensions });
  return createProxyHandler({
    engine: 'qdrant', defaultCollection: settings.collection, version,
    create: (collection) => new QdrantAdapter(collection, embedder, { url: settings.qdrantUrl }),
    beforeEnsure: async () => { await embedder.resolveDimensions(); }, // QdrantAdapter.ensureCollection sizes the collection from embedder.dimensions
  });
}

if (import.meta.main) {
  const port = Number(process.env.ARRA_PLUGIN_PORT ?? process.env.PORT ?? 0);
  const settings = loadSettings();
  // A missing embedder is not fatal to boot: /health answers, and every data route says what to set.
  let handler: ReturnType<typeof createService> | undefined;
  let failure: string | undefined;
  try { handler = createService(settings); } catch (error) { failure = error instanceof Error ? error.message : String(error); }
  const server = Bun.serve({
    hostname: '127.0.0.1', port,
    fetch: (request) => {
      if (handler) return handler(request);
      if (new URL(request.url).pathname === '/health') return Response.json({ status: 'degraded', name: 'qdrant', error: failure });
      return Response.json({ error: 'vector proxy server error', message: failure }, { status: 500 });
    },
  });
  console.log(`[arra-vector-qdrant] listening on ${server.hostname}:${server.port}`);
}
