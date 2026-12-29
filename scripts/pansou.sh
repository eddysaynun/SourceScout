#!/bin/sh
set -eu
# Override either list to test a subset without editing the image.
channels=Quark_Movies,quark_res,vip115hot,gotopan,bdbdndn11,wangpan_HD,yydf_hzl,jdjdn1111,taoxgzy,hdhhd21,shareAliyun,Q66Share,bdwpzhpd,leoziyuan,XiangxiuNBB,yunpanx,Aliyun_4K_Movies,baicaoZY,peccxinpd,yunpanuc,ucquark,yunpanxunlei,PanjClub,Channel_Shares_115,netdisk_movies,tgsearchers7,kkwpzy,qukanmovie,quarkfree
plugins=dyyjpro,quarkres,huban,meitizy,duoduo,ouge,xiaozhang,quarktv,erxiaopan,haitunsou,jutoushe,ikantv,kkv,melost,xiaoyu,lou1,zxzj
set -- --rm
if [ "${PAN_PERSIST:-0}" = 1 ]; then
  set -- -d --restart unless-stopped
fi
exec docker run "$@" --name "${PAN_NAME:-resource-search-pansou}" --security-opt=no-new-privileges --cap-drop=ALL --pids-limit 128 --memory=512m --cpus=1 \
 -p "127.0.0.1:${PAN_PORT:-18888}:8888" -e CHANNELS="${PAN_CHANNELS:-$channels}" \
 -e ENABLED_PLUGINS="${PAN_PLUGINS:-$plugins}" -e ASYNC_PLUGIN_ENABLED=true \
 -e TG_CHANNEL_REQUEST_TIMEOUT_SECONDS=9 -e PLUGIN_TIMEOUT=15 ghcr.io/fish2018/pansou@sha256:bec0912fba7d1a6c6f72f6a32ae1cb99879324c11e217c993b0af27dd516099d
