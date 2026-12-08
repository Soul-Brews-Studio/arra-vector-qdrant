/** The plugin repo's own shape: manifest, settings, the service's refusal, and "the adapter is arra's, unchanged". */
import { describe, expect, mock, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../serve.ts';
import { status } from '../index.ts';
import { loadSettings } from '../src/settings.ts';
import { post } from './_helpers.ts';

mock.module('@qdrant/js-client-rest', () => ({ QdrantClient: class {} })); // no client may reach a real Qdrant from a test
const root = join(import.meta.dir, '..');
const manifest = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8'));
const sha = (path: string) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex');

/** Copied from arra-oracle-v3 43983c53 (src/vector/...). Verbatim: a change here is a change to the engine. */
const COPIED: Record<string, string> = {
  'src/adapters/qdrant.ts': '34765cdd152d5a3ffea12b5988100434e06318303fd40e32bc7ce6cb1a8c4281',
  'src/adapter.ts': '76ff16832bac07ac03e51e71e5efc26f77183eb5c5066f59e2f8a0be7f7385d6',
  'src/types.ts': '070b2abe9b17af86a368cebc615d59e99ec4928e5dc08f29b8386254ff76e7d2', // lines 1-19 of src/vector/types.ts
};

describe('plugin.json', () => {
  test('declares the engine, the server and the status route the way arra reads them', () => {
    expect(manifest.name).toBe('arra-vector-qdrant');
    expect(manifest.vectorEngines).toEqual([{ name: 'qdrant', protocol: 'vector-proxy-v1' }]);
    expect(manifest.server).toMatchObject({ command: 'bun', args: ['serve.ts'], healthPath: '/health' });
    expect(manifest.apiRoutes[0]).toMatchObject({ path: '/api/plugins/arra-vector-qdrant/status', handler: 'status' });
    expect(existsSync(join(root, manifest.entry))).toBe(true);
    expect(typeof status).toBe('function');
  });
  test('config has no secret: a key never sits in a file', () => {
    expect(JSON.stringify(manifest.config)).not.toMatch(/key|token|secret/i);
    expect(Object.keys(manifest.configSchema.properties)).toEqual(expect.arrayContaining(Object.keys(manifest.config)));
  });
});

describe('the copied adapter files are unchanged', () => {
  test.each(Object.entries(COPIED))('%s matches the pinned sha256', (path, expected) => {
    expect(sha(path)).toBe(expected);
  });
});

describe('size and imports', () => {
  test('every file of ours is at most 250 lines and nothing imports arra core', () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { if (name === 'node_modules' || name === '.git') continue; const p = join(dir, name); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
    walk(root);
    for (const file of files.filter((f) => /\.(ts|json|md)$/.test(f) && !f.endsWith('bun.lock'))) {
      const rel = file.slice(root.length + 1);
      if (rel in COPIED) continue;
      expect([rel, readFileSync(file, 'utf8').split('\n').length <= 250]).toEqual([rel, true]);
    }
    // an `@/x` import must be a file of this repo (tsconfig maps `@/*` to `src/*`), never arra core
    for (const file of files.filter((f) => f.endsWith('.ts') && !f.includes('/tests/'))) {
      for (const [, target] of readFileSync(file, 'utf8').matchAll(/from ['"]@\/([^'"]+)['"]/g)) expect([file.slice(root.length + 1), target, existsSync(join(root, 'src', target))]).toEqual([file.slice(root.length + 1), target, true]);
    }
  });
});

describe('settings and the service', () => {
  const write = (config: unknown) => { const dir = mkdtempSync(join(tmpdir(), 'arra-vq-')); const path = join(dir, 'plugin.json'); writeFileSync(path, JSON.stringify({ config })); return path; };
  test('the config block, then the environment on top; bad values name the field', () => {
    const path = write({ qdrantUrl: 'http://q.test:6333/', embedEndpoint: 'http://e.test/', collection: 'docs', dimensions: 4 });
    expect(loadSettings(path, {})).toEqual({ qdrantUrl: 'http://q.test:6333', embedEndpoint: 'http://e.test', embedModel: undefined, dimensions: 4, collection: 'docs' });
    expect(loadSettings(path, { QDRANT_URL: 'http://env:1', ORACLE_VECTOR_COLLECTION: 'c2', ARRA_EMBED_MODEL: 'm' })).toMatchObject({ qdrantUrl: 'http://env:1', collection: 'c2', embedModel: 'm' });
    expect(() => loadSettings(write({ qdrantUrl: 'ftp://x' }), {})).toThrow('config.qdrantUrl must be an http(s) URL');
    expect(() => loadSettings(write({ dimensions: 0 }), {})).toThrow('config.dimensions must be a positive integer');
    expect(() => loadSettings(write({ collection: '../x' }), {})).toThrow('config.collection must match');
    expect(loadSettings(write({}), {}).collection).toBe('oracle_knowledge');
  });
  test('the shipped plugin.json loads, and without an embedder the service says what to set', async () => {
    const settings = loadSettings(join(root, 'plugin.json'), {});
    expect(settings).toMatchObject({ qdrantUrl: 'http://localhost:6333', collection: 'oracle_knowledge', embedEndpoint: undefined });
    expect(() => createService(settings)).toThrow('config.embedEndpoint');
    expect(await status()).toMatchObject({ engine: 'qdrant', ready: false });
    const handler = createService({ ...settings, embedEndpoint: 'http://127.0.0.1:1' });
    const res = await handler(post('http://x/vectors/query', { text: 'hi' }));
    expect(res.status).toBe(500); // the embedder is down: the store says so, and /health turns degraded
  });
});
