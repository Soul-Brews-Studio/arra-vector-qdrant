/** RemoteEmbedder against a real local server speaking the embedder contract (127.0.0.1, no outside network). */
import { afterEach, describe, expect, test } from 'bun:test';
import { RemoteEmbedder } from '../src/embedder.ts';

type Handler = (request: Request, body: any) => Response | Promise<Response>;
const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => { for (const s of servers.splice(0)) s.stop(true); });
function serve(handler: Handler) {
  const seen: Array<{ method: string; path: string; body?: any }> = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body = request.method === 'POST' ? await request.json() : undefined;
    seen.push({ method: request.method, path: new URL(request.url).pathname, body });
    return handler(request, body);
  } });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

describe('RemoteEmbedder', () => {
  test('sends texts and input beside type and model, learns the dimension, accepts the three answer shapes', async () => {
    const native = serve((_r, b) => Response.json({ embeddings: b.texts.map(() => [1, 2, 3]) }));
    const embedder = new RemoteEmbedder({ endpoint: native.url, model: 'm' });
    expect(embedder.dimensions).toBe(0);
    expect(await embedder.embed(['a', 'b'], 'query')).toEqual([[1, 2, 3], [1, 2, 3]]);
    expect(native.seen[0]).toEqual({ method: 'POST', path: '/embed', body: { texts: ['a', 'b'], input: ['a', 'b'], type: 'query', model: 'm' } });
    expect(embedder.dimensions).toBe(3);
    const openai = serve(() => Response.json({ data: [{ embedding: [2], index: 1 }, { embedding: [1], index: 0 }] }));
    expect(await new RemoteEmbedder({ endpoint: openai.url }).embed(['a', 'b'])).toEqual([[1], [2]]);
    const single = serve(() => Response.json({ embedding: [4, 4] }));
    expect(await new RemoteEmbedder({ endpoint: single.url }).embed(['a'])).toEqual([[4, 4]]);
  });

  test('a wrong count, an empty vector or a non-number is an error, never a truncation', async () => {
    for (const answer of [{ embeddings: [[1]] }, { embeddings: [[1], []] }, { embeddings: [[1], ['x']] }, {}]) {
      const fake = serve(() => Response.json(answer));
      await expect(new RemoteEmbedder({ endpoint: fake.url }).embed(['a', 'b'])).rejects.toThrow('unusable answer for 2 text(s)');
    }
  });

  test('429 and 503 retry once; another status does not', async () => {
    let n = 0;
    const flaky = serve(() => (n++ === 0 ? new Response('busy', { status: 503 }) : Response.json({ embeddings: [[1]] })));
    expect(await new RemoteEmbedder({ endpoint: flaky.url, retryDelayMs: 0 }).embed(['a'])).toEqual([[1]]);
    expect(flaky.seen).toHaveLength(2);
    const broken = serve(() => new Response('boom', { status: 500 }));
    await expect(new RemoteEmbedder({ endpoint: broken.url, retryDelayMs: 0 }).embed(['a'])).rejects.toThrow('embedder answered 500: boom');
    expect(broken.seen).toHaveLength(1);
    const stuck = serve(() => new Response('', { status: 503 }));
    await expect(new RemoteEmbedder({ endpoint: stuck.url, retryDelayMs: 0 }).embed(['a'])).rejects.toThrow('503');
    expect(stuck.seen).toHaveLength(2);
  });

  test('resolveDimensions: the setting, then /info (by model, or the only model), then one probe embedding', async () => {
    const set = serve(() => new Response('unused', { status: 500 }));
    expect(await new RemoteEmbedder({ endpoint: set.url, dimensions: 8 }).resolveDimensions()).toBe(8);
    expect(set.seen).toEqual([]);
    const info = serve((request) => (new URL(request.url).pathname === '/info' ? Response.json({ models: [{ name: 'a', dimensions: 4 }, { name: 'b', dimensions: 5 }] }) : new Response('', { status: 500 })));
    expect(await new RemoteEmbedder({ endpoint: info.url, model: 'b' }).resolveDimensions()).toBe(5);
    const probe = serve((request, body) => (new URL(request.url).pathname === '/info' ? new Response('', { status: 404 }) : Response.json({ embeddings: body.texts.map(() => [1, 2, 3, 4, 5, 6]) })));
    const embedder = new RemoteEmbedder({ endpoint: `${probe.url}/embed` });
    expect(await embedder.resolveDimensions()).toBe(6);
    expect(probe.seen.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /info', 'POST /embed']);
    expect(embedder.dimensions).toBe(6);
  });
});
