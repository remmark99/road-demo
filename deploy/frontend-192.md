# Release the 192 frontend (Dokploy Swarm stack)

## Promotion gate — off until the owner opts in

PRs never publish. On `codex/autonomy125`, `build` runs poller tests, four image-build
regressions (switches, endpoint, signed scope, hardware config), compiles Next and boots
an isolated unlicensed fixture. The **smoke** probes only revision JSON, BUILD_ID and
403/invalid license; it does not test login, customer data, browser workflows or routing.
`functional` separately runs `npm run typecheck:notifications` and **every**
`tests/*.test.cjs` and `tests/*.test.mjs` on pinned Node 24, frozen root pnpm lock and
`npm ci --prefix tests`. This includes both named tests/package.json suites. Native
opt-in integration tests still need their own fixtures. Neither job tolerates failures.
`publish` needs both jobs green, a push to the customer branch and `FRONTEND192_RELEASE=enabled`.
It rebuilds with approved browser inputs, smoke-tests and pushes **that exact image**;
no production image tar is uploaded as a GitHub Actions artifact. The offline-installed
poller requires a merged PR at current tip and successful build, functional and publish
jobs from the same push attempt, not a skipped job, a tag or a green preview.

### Private artifact and provenance (choose one policy, never fall back on failure)

* Owner must pre-provision/confirm **private** `ghcr.io/remmark99/frontend-192-signed-004`
  and grant only this workflow package write. Check ACLs and inheritance separately from
  visibility. The publisher checks private visibility by API before building/pushing;
  a 404, public package or inaccessible package is a stop, not permission to change visibility.
  Use the actual customer browser anon/cookie and approved map/modules variables from
  the workflow; **no runtime secrets**. Restrict access to Actions variables/logs;
  browser inputs are bundled into the client, not secrets. Do not enable publication
  on a public source workflow if release metadata or these inputs must remain private.
* `github`: set repo variable and local `FRONTEND192_PROVENANCE=github`. Require PR
  review + required `build`/`functional` checks, no direct pushes, force pushes or
  bypass on the customer branch; owner reviews effective rules, including workflow
  changes. `protected=true` is a necessary signal, not proof of those settings.
  `gh attestation verify` checks immutable OCI digest, signer workflow, exact ref/SHA
  and hosted runner. Private/internal repository attestations require **Enterprise Cloud**;
  private branch protection needs Pro (personal), Team or Enterprise, not private Free.
* `operator`: no GitHub attestation entitlement or branch-protection feature required.
  Set both policies to `operator`. No GitHub attestation is claimed. Independent release
  owner reviews actual merge/diff (especially workflows), exact successful run/attempt,
  build inputs and immutable digest from that trusted publish run against the private
  registry. Do not sign just a tag or a digest supplied by a developer. If run integrity
  cannot be established, stop. Owner signs this exact newline-terminated statement on
  a separate trusted machine, never in CI. This is a human provenance endorsement,
  not a GitHub builder certificate:

  ```sh
  printf '%s %s %s %s %s %s\n' remmark99/road-demo codex/autonomy125 \
    .github/workflows/frontend192.yml "$SHA" "$IMAGE_AT_DIGEST" tpbmq-AMy7RWIK9FzKDLR > statement
  ssh-keygen -Y sign -f "$OWNER_KEY" -n frontend192-release statement
  ```

  Deliver only `statement.sig` as `/etc/frontend192-release/approvals/$SHA.sig` and pin
  `release-owner namespaces="frontend192-release" ssh-ed25519 <public-key>` in
  `/etc/frontend192-release/allowed_signers`, root-managed, not writable by service or CI.
  No key material, signature upload or customer deploy credentials in this PR.

Sources: [GHCR auth and visibility](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry),
[attestation availability](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations),
[branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

### Operator setup and recovery (not installed by this PR)

1. Use a trusted internal operator host, not the application container. Install reviewed
   `release192.py` at `/opt/frontend192-release/release192.py` (root-owned), Python 3.9+,
   `skopeo`, OpenSSH `-Y` and recent `gh` with the verifier flags above. Create dedicated
   unprivileged `frontend192-release` user/group. Stage units from this directory without
   starting them; no Docker socket, git checkout, SSH deploy key or root shell required.
2. Provision root-managed `/etc/frontend192-release/settings` (0600, systemd reads it):
   `FRONTEND192_PANEL` = trusted TLS panel base (or loopback), `FRONTEND192_KEY_FILE` =
   service-readable file scoped to read/update/deploy only this compose + read its deployment
   history, `FRONTEND192_CA` = CA for customer origin, `GH_TOKEN` = dedicated private repo
   contents, PRs, actions, metadata and (github mode) attestations read credential,
   `FRONTEND192_PROVENANCE` and `DOCKER_CONFIG=/etc/frontend192-release/docker`. Restrict
   that directory/config.json to the service reader. Populate via `docker --config "$DOCKER_CONFIG"
   login ghcr.io -u "$READER" --password-stdin` with dedicated classic PAT `read:packages`
   fed from a secret store (SSO if required); use Docker-compatible auth, not an inaccessible
   desktop helper. `gh` and `skopeo` must both read it under service sandbox. Separately prove
   **Dokploy/Swarm on the pinned node** can pull the same private digest on cold cache and
   forward registry auth; a poller login or cached image is not evidence. No public fallback.
3. Single writer only: serialize manual operations, verify no in-flight jobs, compare actual
   stack/target to installed pin. Keep exact previous saved compose bytes **and** its usable
   immutable image on pinned node/private backup; verify it boots, note prior BUILD_ID,
   marker, route and valid hardware license. Rehearse through Dokploy in staging. Only then
   owner creates root-managed empty `/etc/frontend192-release/rollback-ready/<sha256>` where
   hash is SHA-256 of **exact previous composeFile UTF-8 bytes**, no added newline. Refresh
   for each new rollback source; remove clearance if image pruned or environment changes.
4. Create private state directory (unit StateDirectory or equivalent). With service identity
   and same settings run `python3 -IB /opt/frontend192-release/release192.py` **without**
   `--apply`. Require `Verified candidate` (no eligible tip is not a successful dry-run).
   Confirm TLS, pull, actual Dokploy `deployment.allByCompose` title/status schema and
   routing before authorizing timer. Only an owner after acceptance installs/enables units;
   monitor journal + alert on service failures and stale pending state.
5. **Queue ACK is not completion.** Prior spec + unique title are fsynced to private
   `pending` before any mutation. Require this target/title exactly once and `done`,
   customer-CA marker and valid license, then re-read saved spec/idle state before accept.
   Timeout, crash, drift, duplicate title or failed write leaves promotion blocked. Freeze
   timer, wait for any in-flight queue to settle; inspect this title, saved spec, actual
   Swarm digest and live checks. Do not retry blindly. If candidate is bad, restore the
   exact `pending.previous` spec through Dokploy only, deploy without fresh volumes,
   wait for **that** deployment, verify previous digest/task/BUILD_ID, route and license.
   If no write occurred, verify old state instead. Archive pending under lock only after
   operator reconciliation, retain evidence, keep timer off until bad tip superseded or
   explicitly corrected; no automatic rollback over an ambiguous writer/queue.

## Manual procedure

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
