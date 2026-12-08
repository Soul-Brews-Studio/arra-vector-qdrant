# arra-vector-qdrant: Qdrant as an arra vector engine.  `just` lists the recipes.
# ARRA_SRC: an arra-oracle-v3 checkout, for the tests that run arra's own loader and compare against its files.
plugins := env_var_or_default("ARRA_PLUGINS", env_var("HOME") + "/.arra/plugins")
arra := env_var_or_default("ARRA_SRC", "../arra-oracle-v3")
port := env("PORT", "47911")

default:
    @just --list

# type-check the plugin and its tests
check:
    bunx tsc --noEmit

# adapter, proxy server, embedder client, manifest: no network, no Qdrant
test:
    bun test --isolate

# the same, plus arra's loader and factory resolving adapter "qdrant" to this plugin (needs an arra checkout)
prove:
    ARRA_SRC={{arra}} bun test --isolate

# run the engine on 127.0.0.1:$PORT (arra starts it itself from plugin.json "server")
serve:
    ARRA_PLUGIN_PORT={{port}} bun serve.ts

# copy this checkout into arra's plugin folder (a no-op when it already is that folder)
install:
    #!/usr/bin/env bash
    set -euo pipefail
    dest="{{plugins}}/arra-vector-qdrant"
    if [ "$(cd "$dest" 2>/dev/null && pwd -P)" = "$(pwd -P)" ]; then echo "already installed here: $dest"; exit 0; fi
    mkdir -p "$dest"
    rsync -a --exclude .git --exclude node_modules --exclude tests ./ "$dest/"
    echo "installed: $dest (arra picks it up without a restart)"

# bump the CalVer version (yy.m.d-alpha.HMM) in plugin.json and package.json; `just calver --check` only prints
calver *ARGS:
    bun scripts/calver.ts {{ARGS}}
