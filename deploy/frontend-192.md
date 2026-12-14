# Release the 192 frontend (manual Dokploy Swarm stack)

Git merges do not deploy this frontend. Target only `Frontend 192 — signed 004`
(`tpbmq-AMy7RWIK9FzKDLR`, stack `frontend-192-004-tj9xnl`) on 192.168.205.125.
Leave the legacy Application's push/preview triggers OFF and its shared file routers alone.
Do not add a Dokploy Domain, edit a generated compose file or run `docker service update`.

1. Prepare/test the new frontend artifact **before** changing traffic. Use the approved source revision, frozen pnpm lock and production public build inputs; keep the runtime env, license, hardware ID and Git credentials out of the build context/image. The image must contain its own Next build, map and certificate. Record revision, BUILD_ID and immutable image reference. Make the exact image available on the pinned 192 node; verify with `docker image inspect "$IMAGE"`. Retain the previous digest on that node and its saved rendered spec. A moving tag or just editing source in Git is not a release.
2. Render the raw stack on an operator machine. `IMAGE` is the full new `repository@sha256:...` reference. `NODE` is the pinned 192 manager ID (`docker info --format '{{.Swarm.NodeID}}'` on 192); `RUNTIME_ENV`, `LICENSE`, `HARDWARE_ID` are the **existing absolute paths on 192**, not file contents. Get them from the current raw stack in Dokploy. Do not source, print, copy into the repo or commit any of these files. Keep rendered specs outside the checkout.

   ```sh
   python3 deploy/render-frontend-192.py --image "$IMAGE" --node "$NODE" \
     --runtime-env "$RUNTIME_ENV" --license "$LICENSE" --hardware-id "$HARDWARE_ID" \
     > "$HOME/frontend-192-release.json"
   ```

3. Review the diff against the saved spec (including all service labels). Save the rendered JSON as the **raw compose body** in the existing Dokploy **stack**; leave `autoDeploy` and `createEnvFile` false. Deploy that stack, without a build or fresh volumes. This same operation updates the image **and** persists the route. The exact 192 `websecure` host at priority 150 beats the shared site (100) but not video (200) or API (300). Do not raise it above those path routers. The HTTP redirect and default TLS configuration remain independent.
4. Wait for this deployment to finish, check one running task with expected digest/BUILD_ID, strict hardware binding, and exactly two read-only mounts. From Traefik's local API check `frontend192-site@swarm` is enabled with the exact rule and its server address is this task on `dokploy-network:3000`. Use the customer CA to verify the public IP and certificate:

   ```sh
   curl --fail --cacert "$CUSTOMER_CA" -D - https://192.168.205.125/login -o /dev/null
   curl --fail --cacert "$CUSTOMER_CA" -D /dev/stderr https://192.168.205.125/api/license | jq -e '.valid == true'
   ```

   Require 200 and `X-Frontend-Route: frontend192-site` on both. Do not infer a credentialed session from the login page. Check the existing file routers and legacy service have not changed.
5. Roll back an artifact by saving and deploying the last known-good raw stack/digest. To reverse the original route handoff, remove **only** the `deploy.labels` block from this replacement stack and redeploy it: the shared router then wins again. Verify the route marker disappears and the old service is healthy. Never edit the shared router to roll back 192.
