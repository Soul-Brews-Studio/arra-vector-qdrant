import type { EmbeddingProvider, VectorDocument, VectorQueryResult, VectorStoreAdapter } from '../src/types.ts';

export class FakeEmbedder implements EmbeddingProvider {
  readonly name = 'fake';
  calls: Array<{ texts: string[]; type?: string }> = [];
  constructor(public dimensions = 3) {}
  async embed(texts: string[], type?: 'query' | 'passage'): Promise<number[][]> {
    this.calls.push({ texts, type });
    return texts.map((_, i) => [9 + i, 8 + i, 7 + i]);
  }
}

/** An in-memory VectorStoreAdapter that records what the server asked of it. */
export class FakeStore implements VectorStoreAdapter {
  readonly name = 'fake';
  calls: string[] = [];
  docs: VectorDocument[] = [];
  constructor(readonly collection: string, private readonly failOn?: string) {}
  private note(call: string) { this.calls.push(call); if (this.failOn === call) throw new Error(`${call} failed`); }
  async connect() { this.note('connect'); }
  async close() { this.note('close'); }
  async ensureCollection() { this.note('ensureCollection'); }
  async deleteCollection() { this.note('deleteCollection'); this.docs = []; }
  async addDocuments(docs: VectorDocument[]) { this.note('addDocuments'); this.docs.push(...docs); }
  async query(text: string, limit = 10, where?: Record<string, unknown>): Promise<VectorQueryResult> {
    this.note('query');
    return { ids: this.docs.slice(0, limit).map((d) => d.id), documents: [text], distances: [0.5], metadatas: [where ?? {}] };
  }
  async queryById(): Promise<VectorQueryResult> { return { ids: [], documents: [], distances: [], metadatas: [] }; }
  async getStats() { return { count: this.docs.length }; }
  async getCollectionInfo() { this.note('getCollectionInfo'); return { count: this.docs.length, name: this.collection }; }
}

export const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
