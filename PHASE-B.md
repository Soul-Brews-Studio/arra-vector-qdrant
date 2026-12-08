# PHASE-B: take the engines out of core, and the admin card after them (arra-oracle-v3 #3143)

Written 2026-12-08 against arra-oracle-v3 `43983c53` (branch `feat/split-vector-3143`). Lines are in that tree.
This file is the master list: the other three engine repos (`arra-vector-chroma`, `-cloudflare`, `-turbovec`) carry only their own removals and point here for the shared items.

## Decision in force (lead, reversible)

`sqlite-vec`, `proxy` and `lancedb` STAY in core: `src/config/defaults.ts:43` falls back to lancedb when SQLite cannot load extensions and the live
`vector-server.json` has lancedb on every collection, so a fresh install must work with no plugin. Only `qdrant`, `chroma`, `cloudflare-vectorize` and `turbovec` move,
one repo each. `arra-vector-lancedb` (B4 of the issue) is NOT built. Phase A touched core in three small places: `src/vector/engine-moved.ts` (+test) and one line in
`factory.ts` (the "moved to plugin X, install it" message). Nothing was removed.

## What phase A proved (`just prove` in each repo, `ARRA_SRC` = an arra checkout)

- The copied adapter files are byte-identical to core's (sha256 pinned in `tests/hygiene.test.ts`, compared with core's files under `ARRA_SRC`).
- The engine server answers every `vector-proxy-v1` route with core's status and JSON (`tests/arra-parity.test.ts`, run against `createVectorProxyServer`).
- Collision rule, today: the loader refuses a plugin that declares a built-in name (`vectorEngines.qdrant is a built-in engine name`, `src/plugins/vector-engine-manifest.ts:32`): the plugin is skipped
  whole with a warning and core's `case 'qdrant'` serves the name. Core wins, always. `registerVectorEngine` throws the same for a plugin (`src/vector/engine-registry.ts:25`).
- With the name off `BUILTIN_VECTOR_ENGINES` (phase B step 1, simulated in the test), the plugin loads, `syncPluginVectorEngines` registers it, `createVectorStore({ type: "qdrant" })` returns the plugin's engine
  (the registry is asked first, `factory.ts:48`), and add / query / stats / delete work end to end through arra's `ProxyVectorAdapter` and an in-memory Qdrant. Uninstalling unregisters it.

## Blockers in core: fix BEFORE the first removal (found while building A)

1. **The protocol carries no collection.** `ProxyVectorAdapter` (`src/vector/adapters/proxy.ts:42-47`, requests at `:118-153`) never says which collection; `createVectorProxyServer` is one-collection-per-process
   (`src/vector/proxy-server.ts:22`). The live config has four collections. Fix: `PluginEngineAdapter` (`src/plugins/vector-engine-registration.ts:21-23`) sends `x-arra-collection: <collectionName>`
   (give `ProxyVectorAdapter` an `extraHeaders` constructor option merged in `tenantHeaders`, `proxy.ts:25-29`). The plugin servers already read that header
   (`src/proxy-server.ts` in each repo). Then un-todo the test in `tests/arra-loader.test.ts` ("a collection other than the default reaches the plugin").
2. **Per-collection settings do not travel.** `registered.create({ config })` (`factory.ts:48`) hands the plugin engine a `VectorStoreConfig`, but only `proxyEndpoint` is used
   (`vector-engine-registration.ts:39`). `qdrantUrl`, `qdrantApiKey` (`config-types.ts:35,51,91`), `cfAccountId`, `cfApiToken`, `pythonVersion`, `dataPath`, `embeddingModel` stay behind. Today the plugins read
   `plugin.json` `config` plus env (`QDRANT_URL`, `QDRANT_API_KEY`, `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `ORACLE_CHROMA_*`), which is the same as core's env fallback but cannot differ per collection.
   Decide: forward a small `x-arra-engine-config` JSON header (never a key), or say "one config per engine plugin" in the docs.
3. **No embedder-identity guard for plugin engines.** `factory.ts:48` returns the plugin engine unguarded; the built-ins go through `guardVectorStore` (`factory.ts:90-98`, `embedder-identity.ts`), which stops a collection written with
   model A being queried with model B. Qdrant and Cloudflare vectors are made inside the plugin with its own embedder, so core cannot tell which. Options: the engine answers `embedder: { name, model, dimensions }` on `/health`
   and core's guard reads it; or core keeps embedding and sends `vector` (the `doc.vector` path exists, `adapter.ts` `VectorDocument.vector`).
4. **Settings saved on the Plugins page do not reach the engine process.** The server gets `server.env` and `plugin.json`, not the saved `config` (`src/plugins/unified-server.ts` `childEnv`). `host.config.get()` is handler-only.
5. **Tenancy.** `ProxyVectorAdapter` sends `X-Tenant`; the plugin servers ignore it. Core's chroma path is tenant-scoped (`factory.ts:82` `tenantDataPath`), qdrant is not. Only chroma changes behaviour: honour the header in `arra-vector-chroma` (`tenants/<id>/.chromadb`).
6. **`dead onError` in core's proxy server.** `src/vector/proxy-server.ts:77-80` registers `.onError` after the routes, so Elysia never runs it: a failing store answers 500 with the bare message, not the JSON it declares
   (probe: `bun -e` with a throwing store prints `500 "boom"`). The plugin servers copy what core DOES (bare message), so parity holds. Fix core and the plugins together or neither.

## Core removals, per engine (one PR each, each with a `docs/RETIRED.md` row: restore = install the plugin)

Common to every engine: delete its name from `BUILTIN_VECTOR_ENGINES` (`src/vector/engine-names.ts:2`), its `case` and import in `factory.ts`, add its line to `MOVED_VECTOR_ENGINES`
(`src/vector/engine-moved.ts`, `{ plugin, repo }`) so the failure reads "moved to plugin X (repo), which is not installed. Install it: ...", and regenerate `routes.gen.ts` only if a route file goes (none does).

| engine | files to delete | factory.ts | other core touch points | tests to move or edit |
|---|---|---|---|---|
| qdrant | `src/vector/adapters/qdrant.ts` (220) | import `:8`, `case` `:60-66`, `qdrantUrl/qdrantApiKey` fields `:29,37,156-157` | `package.json:125` `@qdrant/js-client-rest`; `config/defaults.ts:44` (`DEFAULT_VECTOR_LOCAL_ENGINES` lists it); `vector/config-types.ts:4`; `vector/config.ts:142,163`; `config/validate.ts:173`; `vector/proxy-contract.ts:9`; `vector/proxy-server.ts:85` | `tests/unit/vector/adapters.test.ts:15,166-210,515-615` (the QdrantAdapter blocks), `tests/vector/engine-registry.test.ts` (name list), `tests/vector/factory-engine-default.test.ts` |
| chroma | `src/vector/adapters/chroma-mcp.ts` (58), `src/chroma-mcp.ts` (494) | import `:5`, `case` `:81-85`, `pythonVersion` `:28,37,155` | `package.json` `@modelcontextprotocol/sdk` STAYS (MCP server uses it); `tests/build/file-size.test.ts:32` (drop the `src/chroma-mcp.ts` entry); `tests/build/no-shared-db-reset.test.ts` | `tests/unit/vector/adapters.test.ts:14` (ChromaMcpAdapter), `tests/vector/factory-chroma-default.test.ts`, `tests/vector/embeddings-chroma-internal.test.ts` (embedder `chromadb-internal` is NOT the engine: keep) |
| cloudflare-vectorize | `adapters/cloudflare-vectorize.ts` (324), `cloudflare-worker.ts` (244), `cloudflare.ts` (71), `vectorize.ts` (178) | import `:9`, `case` `:67-69`, `cf*` fields `:30,38,158-159` | **`src/vector/embeddings.ts:235` requires `./adapters/cloudflare-vectorize.ts` for `CloudflareAIEmbeddings`: extract it (about 60 lines) to core or the `cloudflare-ai` embedder breaks for every other engine**; `tests/build/file-size.test.ts:37`; `scripts/bge-m3-drift-benchmark.ts:1`; `tests/integration/mcp-worker-db-vector.test.ts` (uses the adapters directly) | `tests/vector/vectorize-adapter.test.ts`, `tests/vector/cloudflare-worker-vector.test.ts`, `tests/vector/factory-cloudflare-vectorize.test.ts` |
| turbovec | `src/vector/adapters/turbovec.ts` (22) | import `:12`, `case` `:78-80` | `services/turbovec/` STAYS (the service is not the adapter); `vector/proxy-contract.ts:9` | `tests/http/vector/turbovec.test.ts` (move; its third test, "config API accepts turbovec", needs the validation fix below) |

Gate for each PR, on the integrated base (CLAUDE.md P9): `bunx tsc --noEmit`; `bun test --isolate` per directory of `tests/vector/ tests/unit/vector/ tests/http/vector/ tests/plugins/ tests/build/ tests/mcp/`
(exit 133 is a bun crash). `src/` shrinks by 220 + 552 + 817 + 22 = 1,611 lines plus the `factory.ts` cases; report the real number.

## Config validation still names the built-in list (the fix, one change, do it with the first removal)

Plugin engines are only reachable if the config surfaces accept their names. Today each has its own copy of the list, and the route is `PUT /api/vector/config/:collection` (the SDK doc calls it PATCH):

| surface | where | what it does with an unknown adapter |
|---|---|---|
| `PUT /api/vector/config/:collection` | `src/routes/vector/config-model.ts:7-15` `adapterSchema` = `t.Union` of literals | Elysia 422 |
| `POST /api/vector/collections` and updates | `src/routes/vector/collections-model.ts:9-16` (no `turbovec` at all) | 422 |
| `oracle_vector_set` | `src/tools/vector.ts:39` `ADAPTERS`, `:54` `enum: ADAPTERS` | the MCP client refuses the enum |
| `arra-cli vector-config` | `src/cli/commands/vector-config.ts:13,55,130` | throws `adapter must be one of ...` |
| indexer config route | `src/routes/indexer/config.ts:16` | lists five names |
| type | `src/vector/types.ts:35-43` `VectorDBType` union; `src/config/schema.ts:131-135` | compile-time only |

Fix: one function `isKnownVectorEngine(name)` = built-in or `getVectorEngine(name)` (new file next to `engine-names.ts`), `t.String()` in both models with a check in the handler that answers 400
`unknown adapter "x"; use one of: <built-ins + registered>` (or the moved-to-plugin message), `ADAPTERS` in the tool built per call (`tools/list` is per request, so `enum` can list what is registered now),
`vector-config.ts` calling the same function, and `VectorDBType = BuiltinVectorEngine | (string & {})`. Test: set `adapter: "e-live"` through all four surfaces with a registered engine and get 200; unregister it and get the same 400.

## Later card: the 16 admin routes (NOT part of this pass)

Plugin `arra-vector-admin`: `apiRoutes` + `pages` (`/vector/documents`, `/vector/index`, needs #3134), `depends: []`. The files are in `src/routes/vector/`:

| route | file:line |
|---|---|
| `GET /api/vector/cost-estimate` | `cost.ts:79` (+ `costs-model.ts`, `src/vector/cost-estimation.ts` 150, `cost-estimator.ts` 128) |
| `GET /api/vector/costs` | `costs.ts:4` |
| `POST /api/vector/costs/usage` | `costs-usage.ts:5` |
| `GET /api/vector/documents` | `documents.ts:104` |
| `GET /api/vector/entities/search` | `entity-search.ts:61` (no caller in `src/` or `frontend/src`: confirm it is dead before moving it) |
| `GET /api/vector/export` | `export.ts:11` (+ `export-model.ts`; `export-formats.ts` and `export-format-streams.ts` STAY, `src/routes/export/build.ts:7` imports them) |
| `GET /api/vector/export/formats` | `export-formats-list.ts:5` |
| `GET /api/vector/export/progress` | `export-progress.ts:7` |
| `GET /api/vector/fanout` | `fanout.ts:17` (+ `fanout-model.ts`, `src/vector/fanout-query.ts` 126, `query-cache.ts` 78, `fan-out.ts` 156 only if unreferenced) |
| `GET /api/vector/fanout/cache` | `fanout-cache.ts:5` |
| `DELETE /api/vector/fanout/cache` | `fanout-cache-clear.ts:5` |
| `POST /api/vector/index/start` | `index-start.ts:8` (+ `indexer-job.ts` 161, `indexer-proxy.ts` 42, `indexer-source.ts` 115) |
| `GET /api/vector/index/status` | `index-status.ts:6` |
| `POST /api/vector/index/stop` | `index-stop.ts:6` |
| `GET /api/vector/index/models` | `index-models.ts:5` |
| `GET /api/vector/models` | `models.ts:5` |

Tests: 19 files in `tests/http/vector/` (cost*, documents*, entity-search, export*, fanout*), 1,357 lines. Frontend: Documents and Index tabs of `frontend/src/pages/vector/` (about 694 lines, unverified).

### The sidecar problem (why this card cannot start from the HTTP side)

`src/vector-server.ts` (the `bun run vector` sidecar, `package.json:68-70`) mounts `routes.gen.ts` as one unit (`:21,57-58`) next to `createVectorProxyServer` (`:55`) and loads no plugins:
there is no `loadUnifiedPlugins` in the file. `src/extensions/vector/routes.ts:2-3` does the same in the main server. Moving the 16 routes out of `routes.gen.ts` therefore removes them from the sidecar,
and a plugin cannot put them back there: the Elysia tree is compiled once (`docs/design/plugin-embedder-vector.md:36-38`), and plugin routes go through the runtime dispatcher (`src/plugins/runtime-routes.ts`), which the sidecar does not have.
Pick one before moving anything: (a) the sidecar calls `loadUnifiedPlugins` and mounts `runtime-routes.ts` (about 15 lines, but then the sidecar runs arbitrary plugins and needs the plugin dir flags),
(b) the sidecar documents that it loses the 16 routes (nothing in `scripts/` calls them on `:47790`; check `rg "vector/(index|export|fanout|costs)" scripts frontend/src` first),
(c) keep the 16 routes in core under a `ORACLE_VECTOR_ADMIN=1` mount for the sidecar only. Engines are independent of this: the proxy engine servers ARE plugin servers and need no mount in the sidecar.
Whichever is picked, the engine plugins also matter here: the sidecar's `createVectorStore` has no `onVectorEngines`, so a sidecar configured with `adapter: "qdrant"` after phase B fails with the moved-to-plugin message unless it registers engines too (same 15 lines).
