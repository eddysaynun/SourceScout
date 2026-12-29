#!/bin/sh
set -eu
exec docker run --rm --name resource-search-pansou --security-opt=no-new-privileges --cap-drop=ALL --pids-limit 128 --memory=384m --cpus=1 \
 -p 127.0.0.1:18888:8888 -e CHANNELS=Quark_Movies,quark_res,vip115hot \
 -e ENABLED_PLUGINS=dyyjpro,quarkres,huban -e ASYNC_PLUGIN_ENABLED=true \
 -e PLUGIN_TIMEOUT=18 ghcr.io/fish2018/pansou@sha256:bec0912fba7d1a6c6f72f6a32ae1cb99879324c11e217c993b0af27dd516099d
