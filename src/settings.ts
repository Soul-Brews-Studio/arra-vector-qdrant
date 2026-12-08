/**
 * Settings: the `config` block of plugin.json, checked here (arra checks it against `configSchema` too), with
 * environment overrides. The Qdrant API key is only ever read from QDRANT_API_KEY, by the adapter: it never sits in a file.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Settings {
  qdrantUrl?: string;
  /** Where texts become vectors: an embedder-contract service (`POST <embedEndpoint>/embed`). */
  embedEndpoint?: string;
  embedModel?: string;
  dimensions?: number;
  /** The collection a request without `x-arra-collection` means. */
  collection: string;
}

export const DEFAULT_COLLECTION = 'oracle_knowledge'; // arra src/const.ts COLLECTION_NAME

const httpUrl = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string' || !/^https?:\/\//.test(value)) throw new Error(`config.${field} must be an http(s) URL, got: ${JSON.stringify(value)}`);
  return value.replace(/\/+$/, '');
};

export function loadSettings(path = join(import.meta.dir, '..', 'plugin.json'), env: Record<string, string | undefined> = process.env): Settings {
  const config = (JSON.parse(readFileSync(path, 'utf8')).config ?? {}) as Record<string, unknown>;
  const dimensions = config.dimensions;
  if (dimensions !== undefined && !(Number.isInteger(dimensions) && (dimensions as number) > 0)) throw new Error('config.dimensions must be a positive integer');
  const collection = (env.ORACLE_VECTOR_COLLECTION || config.collection || DEFAULT_COLLECTION) as string;
  if (typeof collection !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(collection)) throw new Error(`config.collection must match [A-Za-z0-9_.-]{1,128}, got: ${JSON.stringify(collection)}`);
  return {
    qdrantUrl: httpUrl(env.QDRANT_URL || config.qdrantUrl, 'qdrantUrl'),
    embedEndpoint: httpUrl(env.ARRA_EMBED_ENDPOINT || config.embedEndpoint, 'embedEndpoint'),
    embedModel: (env.ARRA_EMBED_MODEL || config.embedModel || undefined) as string | undefined,
    dimensions: dimensions as number | undefined,
    collection,
  };
}
