/**
 * An EmbeddingProvider over the embedder HTTP contract (arra docs/design/embedder-contract.md, version 1):
 * `POST <endpoint>/embed { texts, input, type, model } -> { embeddings, model, dimensions }`, `GET <endpoint>/info`.
 * Qdrant stores vectors the caller computes, so the engine plugin needs an embedding service of its own; any plugin
 * or server that speaks the contract works (arra-embed-chippy, an Ollama-shaped server).
 * Answers accepted: `{ embeddings }`, OpenAI `{ data: [{ embedding, index }] }`, `{ embedding }`. 429 and 503 retry once.
 */
import type { EmbedType, EmbeddingProvider } from './types.ts';

export interface RemoteEmbedderOptions { endpoint: string; model?: string; dimensions?: number; timeoutMs?: number; retryDelayMs?: number }

export class RemoteEmbedder implements EmbeddingProvider {
  readonly name = 'remote';
  private learned?: number;
  constructor(private readonly options: RemoteEmbedderOptions) {}

  get dimensions(): number { return this.learned ?? this.options.dimensions ?? 0; }

  async embed(texts: string[], type?: EmbedType): Promise<number[][]> {
    if (!texts.length) return [];
    const body = JSON.stringify({ texts, input: texts, ...(type ? { type } : {}), ...(this.options.model ? { model: this.options.model } : {}) });
    let response = await this.post(body);
    if (response.status === 429 || response.status === 503) {
      await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs ?? 250));
      response = await this.post(body);
    }
    if (!response.ok) throw new Error(`embedder answered ${response.status}: ${(await response.text().catch(() => '')).slice(0, 200)}`);
    const vectors = parseVectors(await response.json().catch(() => ({})), texts.length);
    this.learned = vectors[0].length;
    return vectors;
  }

  /** The vector length: the setting, else `/info`, else one probe embedding. */
  async resolveDimensions(): Promise<number> {
    if (this.dimensions) return this.dimensions;
    try {
      const info = await fetch(`${baseUrl(this.options.endpoint)}/info`, { signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000) });
      const models = info.ok ? ((await info.json()) as { models?: Array<{ name?: string; dimensions?: number }> }).models ?? [] : [];
      const hit = models.find((m) => m.name === this.options.model) ?? (models.length === 1 ? models[0] : undefined);
      if (hit && Number.isInteger(hit.dimensions) && (hit.dimensions as number) > 0) return (this.learned = hit.dimensions as number);
    } catch { /* no /info: probe below */ }
    return (await this.embed(['dimension probe'], 'passage'))[0].length;
  }

  private post(body: string): Promise<Response> {
    return fetch(`${baseUrl(this.options.endpoint)}/embed`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
    });
  }
}

/** `http://host/x/embed` and `http://host/x` are the same service. */
function baseUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\/+$/, '');
  return trimmed.endsWith('/embed') ? trimmed.slice(0, -'/embed'.length) : trimmed;
}

function parseVectors(body: any, expected: number): number[][] {
  const list: unknown = Array.isArray(body?.embeddings) ? body.embeddings
    : Array.isArray(body?.data) ? [...body.data].sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0)).map((d: any) => d.embedding)
    : Array.isArray(body?.embedding) ? [body.embedding] : undefined;
  const ok = Array.isArray(list) && list.length === expected && list.every((v) => Array.isArray(v) && v.length > 0 && v.every((n) => Number.isFinite(n)));
  if (!ok) throw new Error(`embedder returned an unusable answer for ${expected} text(s)`);
  return list as number[][];
}
