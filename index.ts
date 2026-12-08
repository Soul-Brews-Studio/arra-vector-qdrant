/** Handlers arra calls in its own process. The engine itself runs in serve.ts (plugin.json `server`). */
import { loadSettings } from './src/settings.ts';

/** GET /api/plugins/arra-vector-qdrant/status: what this engine will use. Never answers a key. */
export function status() {
  try {
    const settings = loadSettings();
    return {
      engine: 'qdrant',
      protocol: 'vector-proxy-v1',
      qdrantUrl: settings.qdrantUrl ?? 'http://localhost:6333',
      apiKey: process.env.QDRANT_API_KEY ? 'set (QDRANT_API_KEY)' : 'not set',
      embedEndpoint: settings.embedEndpoint ?? null,
      collection: settings.collection,
      ready: Boolean(settings.embedEndpoint),
      ...(settings.embedEndpoint ? {} : { error: 'set config.embedEndpoint (or ARRA_EMBED_ENDPOINT): Qdrant stores vectors, an embedder-contract service makes them' }),
    };
  } catch (error) {
    return { engine: 'qdrant', ready: false, error: error instanceof Error ? error.message : String(error) };
  }
}
