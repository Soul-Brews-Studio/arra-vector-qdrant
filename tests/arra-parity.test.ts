/** Against an arra checkout (ARRA_SRC): the copied files equal arra's, and our proxy server answers exactly as arra's own. */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProxyHandler } from '../src/proxy-server.ts';
import { ARRA_SRC, arra, arraFile } from './_arra.ts';
import { FakeStore, post } from './_helpers.ts';

const root = join(import.meta.dir, '..');

describe.skipIf(!ARRA_SRC)('against arra-oracle-v3', () => {
  test('src/adapters/qdrant.ts and src/adapter.ts are byte-identical to arra\'s, src/types.ts is lines 1-19 of arra\'s', () => {
    const same = (ours: string, theirs: string) => expect(readFileSync(join(root, ours), 'utf8')).toBe(readFileSync(arraFile(theirs), 'utf8'));
    same('src/adapters/qdrant.ts', 'vector/adapters/qdrant.ts');
    same('src/adapter.ts', 'vector/adapter.ts');
    expect(readFileSync(join(root, 'src/types.ts'), 'utf8')).toBe(readFileSync(arraFile('vector/types.ts'), 'utf8').split('\n').slice(0, 19).join('\n') + '\n');
  });

  test('every vector-proxy-v1 route answers with the same status and JSON as arra\'s createVectorProxyServer', async () => {
    const { createVectorProxyServer } = await arra('vector/proxy-server.ts');
    const theirs = createVectorProxyServer({ store: new FakeStore('oracle_knowledge'), collectionName: 'oracle_knowledge' });
    const ours = createProxyHandler({ engine: 'fake', defaultCollection: 'oracle_knowledge', create: (c) => new FakeStore(c) });
    const docs = [{ id: 'a', document: 'alpha', metadata: { type: 'note' } }, { id: 'b', document: 'beta', metadata: {}, vector: [1, 2, 3] }];
    const B = 'http://vector.local';
    const script: Array<[string, Request]> = [
      ['health cold', new Request(`${B}/health`)],
      ['add', post(`${B}/vectors/add`, { documents: docs })],
      ['add not an array', post(`${B}/vectors/add`, { documents: 'x' })],
      ['add bad element', post(`${B}/vectors/add`, { documents: [{ id: 1 }] })],
      ['query', post(`${B}/vectors/query`, { text: 'hi', limit: 1, where: { type: 'note' } })],
      ['query default limit', post(`${B}/vectors/query`, { text: 'hi' })],
      ['query fractional limit', post(`${B}/vectors/query`, { text: 'hi', limit: 1.9 })],
      ['query negative limit', post(`${B}/vectors/query`, { text: 'hi', limit: -4 })],
      ['query no text', post(`${B}/vectors/query`, {})],
      ['stats', new Request(`${B}/vectors/stats`)],
      ['export unsupported', new Request(`${B}/vectors/export?limit=3`)],
      ['health warm', new Request(`${B}/health`)],
      ['delete', new Request(`${B}/vectors/collection`, { method: 'DELETE' })],
      ['stats after delete', new Request(`${B}/vectors/stats`)],
    ];
    for (const [label, request] of script) {
      const [a, b] = await Promise.all([theirs.handle(request.clone()), ours(request.clone())]);
      expect([label, a.status, await a.json()]).toEqual([label, b.status, await b.json()]);
    }
  });

  test('a store that fails answers the same 500 and bare message in both, and both report degraded', async () => {
    const { createVectorProxyServer } = await arra('vector/proxy-server.ts');
    const theirs = createVectorProxyServer({ store: new FakeStore('c', 'addDocuments'), collectionName: 'c' });
    const ours = createProxyHandler({ engine: 'fake', defaultCollection: 'c', create: (c) => new FakeStore(c, 'addDocuments') });
    const request = post('http://vector.local/vectors/add', { documents: [{ id: 'a', document: 'x', metadata: {} }] });
    const [a, b] = await Promise.all([theirs.handle(request.clone()), ours(request.clone())]);
    expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
    const health = new Request('http://vector.local/health');
    const [ha, hb] = await Promise.all([theirs.handle(health.clone()), ours(health.clone())]);
    expect(await ha.json()).toEqual(await hb.json());
  });
});
