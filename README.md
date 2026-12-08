# arra-vector-qdrant

Qdrant as an [arra-oracle](https://github.com/Soul-Brews-Studio/arra-oracle-v3) vector engine. arra's own `QdrantAdapter` (`src/adapters/qdrant.ts`, copied unchanged from arra-oracle-v3 `43983c53`) runs in a small plugin server that speaks `vector-proxy-v1`; arra's factory builds `adapter: "qdrant"` as a client of it (plugin.json `vectorEngines`).

## Install

```
maw plugin install Soul-Brews-Studio/arra-vector-qdrant
```

Update: `maw plugin update arra-vector-qdrant`

## Quick start

Qdrant stores vectors, so the engine needs an embedding service. Point it at any embedder-contract service (for example the `arra-embed-chippy` plugin) in `plugin.json`, then reload plugins:

```
"config": { "qdrantUrl": "http://localhost:6333", "embedEndpoint": "http://127.0.0.1:47778/api/plugins/arra-embed-chippy/server" }
export QDRANT_API_KEY=...        # only for a Qdrant that needs one
curl http://127.0.0.1:47778/api/plugins/arra-vector-qdrant/status
```

Then choose the engine for a collection (Studio, Vector; or `oracle_vector_set`; or `ORACLE_VECTOR_DB=qdrant`): `adapter: "qdrant"`.

| Route | What it does |
|---|---|
| `GET /api/plugins/arra-vector-qdrant/status` | the Qdrant URL, whether a key is set (never the key), the embedder endpoint, `ready` |
| `GET /api/plugins/arra-vector-qdrant/server/health` | the engine server's health (`vector-proxy-v1`) |
| `POST .../server/vectors/add` `/query`, `GET .../stats` `/export`, `DELETE .../collection` | the `vector-proxy-v1` routes arra's client calls |

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `qdrantUrl` | `http://localhost:6333` | the Qdrant REST endpoint; `QDRANT_URL` overrides |
| `embedEndpoint` | none (required) | an embedder-contract service: `POST <it>/embed`; `ARRA_EMBED_ENDPOINT` overrides |
| `embedModel` | the service's default | sent as `model`; `ARRA_EMBED_MODEL` overrides |
| `dimensions` | asked from the service | skip the `/info` or probe request |
| `collection` | `oracle_knowledge` | the collection a request without `x-arra-collection` means; `ORACLE_VECTOR_COLLECTION` overrides |

### Secrets: where the Qdrant API key comes from

The API key is read from `QDRANT_API_KEY` only, by this plugin's own server process, and never written to a file. Core does not send it: the
`x-arra-engine-config` header carries the Qdrant URL with any user, password and query removed, and no key. Set the variable in the environment arra
runs in (the plugin server inherits it), then restart or reload plugins. A key typed into `vector-server.json` (`qdrantApiKey`) is no longer used by core and
is not forwarded.

## Notes

- Moved out of core in arra-oracle-v3 #3143 (phase B): core no longer builds `qdrant`, so this plugin is what answers `adapter: "qdrant"`. Without it installed, a collection naming it fails with "moved to plugin ... which is not installed"; a config that uses only `lancedb` or `sqlite-vec` never needs it. See `PHASE-B.md`.
- arra's client sends `x-arra-collection` on every request, so one engine server serves all of a deployment's collections (the `collection` setting is only the default for a caller that sends none). It also sends `x-arra-engine-config` (the collection's `model`, `dataPath`, `pythonVersion`, a credential-free `qdrantUrl`, `cfAccountId`; never a key). This server does not read that header yet: its own settings and environment win.
- Settings come from `plugin.json`; a value saved on the Plugins page reaches `status`, not the server process.
- Dependencies (`@qdrant/js-client-rest`) are fetched by Bun on first start when the folder has no `node_modules`.
- `src/adapters/qdrant.ts`, `src/adapter.ts` and `src/types.ts` (lines 1-19 of arra's) are copies. A test pins their sha256; with `ARRA_SRC` set it compares them with arra's files.

## Development

```
git clone https://github.com/Soul-Brews-Studio/arra-vector-qdrant && cd arra-vector-qdrant
bun install
just check
just test      # no network
just prove     # also runs arra's loader and factory (ARRA_SRC=/path/to/arra-oracle-v3); the checkout needs src/vector/engine-registry.ts (arra-oracle-v3 delta or later)
```

Versioning: CalVer `yy.m.d-alpha.HMM`, `just calver` to bump.
