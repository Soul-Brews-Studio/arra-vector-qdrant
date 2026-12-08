export type { VectorDocument, VectorQueryResult, VectorStoreAdapter } from './adapter.ts';

export type EmbedType = 'query' | 'passage';

/**
 * Embedding provider interface.
 * Separated from storage because ChromaDB handles embeddings internally,
 * while sqlite-vec/Qdrant/LanceDB need external embeddings.
 */
export interface EmbeddingProvider {
  readonly name: string;
  readonly dimensions: number;
  embed(texts: string[], type?: EmbedType): Promise<number[][]>;
  /**
   * Optional: the vector length this provider's service reports for its model, asked before any vector is written
   * (the identity guard reads it). undefined = unknown; throws when the service disagrees with the collection.
   */
  resolveDimensions?(): Promise<number | undefined>;
}
