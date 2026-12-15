#!/usr/bin/env bash
set -euo pipefail
if [[ "$PROD" != true ]]; then
  export NEXT_PUBLIC_SUPABASE_ANON_KEY="fixture.$(printf '%s' '{"role":"anon"}' | base64 -w0).fixture"
  export NEXT_PUBLIC_SUPABASE_COOKIE_NAME=fixture
fi
mkdir "$RUNNER_TEMP/context"
git archive "$REVISION" | tar -x -C "$RUNNER_TEMP/context"
cd "$RUNNER_TEMP/context"
docker build -f deploy/Frontend192.Dockerfile -t frontend192:checked \
  --build-arg REVISION --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY \
  --build-arg NEXT_PUBLIC_SUPABASE_COOKIE_NAME --build-arg NEXT_PUBLIC_MAP_TILES \
  --build-arg NEXT_PUBLIC_DEFAULT_ACTIVE_MODULES .
cid=$(docker run -d --network none -e LICENSE_REQUIRE_HARDWARE_BINDING=1 frontend192:checked)
trap 'docker rm -f "$cid" >/dev/null' EXIT
docker exec -e REVISION "$cid" node -e '
  (async()=>{for(let i=0;i<90;i++){try{const r=await fetch("http://127.0.0.1:3000/api/map/release-"+process.env.REVISION+".json");if((await r.json()).revision===process.env.REVISION)break}catch{}if(i===89)throw Error("not ready");await new Promise(r=>setTimeout(r,1000))}
  const r=await fetch("http://127.0.0.1:3000/api/license");if(r.status!==403||(await r.json()).valid!==false)throw Error("missing license must deny");if(!require("fs").statSync(".next/BUILD_ID").size)throw Error("missing Next build")})()'
