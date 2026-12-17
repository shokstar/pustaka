# Pustaka

**Pustaka** is the standalone authored educational corpus, `content-tree` compiler, cryptographic contract authority, and Convex publisher for **SME Clone**, modeled on Nakafa's `aksara` architecture (ADR 0001, ADR 0002, ADR 0018, Decision 37).

SME Clone owns product presentation, authentication, billing, try-out state, and React renderer implementations. Pustaka owns the authored multi-qualification corpus, `@shoklan/pustaka-contracts`, strict ESTree/MDX compilation into signed `content-tree` payloads, and recoverable publication. Neither repository keeps a second editable copy of what the other repository owns.

## Workspaces

- `packages/contracts` (`@shoklan/pustaka-contracts`): Canonical `ContentTreeElement` (`$node: "element"`), UTF-8 byte ceilings, domain-separated Ed25519 signature contracts (`nakafa.aksara.content-artifact`, `nakafa.aksara.content-release`), reviewed SPKI public key registry (`TRUSTED_CONTENT_KEYS`), renderer manifest contract, and corpus authoring types. Compiled to `dist/*.js` + `dist/*.d.ts` and published to **npm** with a matching `contracts-v<version>` GitHub Release.
- `packages/compiler` (`@pustaka/compiler`): Strict ADR 0001 ESTree policy linter (zero body imports, zero `new Function`, executable policy enforcement) and publish-time `content-tree` evaluator producing zero-runtime-`eval` JSON trees and line-per-block `plainText`.
- `packages/corpus` (`@pustaka/corpus`): Multi-qualification authored corpus (`qualifications/imat/`, `qualifications/igcse/`, `qualifications/a-level/`) with study notes, try-out questions, worked solutions, and chapter/topic definitions.
- `packages/publisher` (`@pustaka/publisher`): Authenticated Convex staged release uploader, fail-closed live renderer compatibility verifier & Next.js cache invalidator (CI/`--prod` require `SITE_URL` + `CONTENT_RUNTIME_TOKEN`), atomic 3-slot activator, forward recovery operator, parity checker, and retention cleanup.
- `apps/cli` (`@pustaka/cli`): Operator CLI (`check`, `release`, `status`, `accept`, `recover`, `abort`, `cleanup`, `parity`, `keygen`, `dev`).
- `apps/service` (`@pustaka/service`): Stateless Bun HTTP compiler/validator microservice (`GET /v1/health`, `POST /v1/compile`) for `smeclone/apps/authoring`. Holds **zero** signing keys or publication tokens.

## Commands

```bash
bun install
bun run build             # Compile @shoklan/pustaka-contracts to dist/*.js and dist/*.d.ts
bun run typecheck         # Zero-error TypeScript check across workspaces, corpus & NodeNext contracts
bun run test              # Vitest contract and compiler security suite
bun run check             # Offline compile, content-tree evaluation, and Ed25519 verification
bun run service           # Start the stateless compiler/validator microservice on :3003
bun run verify:consumer   # Build, audit, pack & verify @shoklan/pustaka-contracts in isolated Node ESM + tsc
bun run keygen            # Generate a fresh Ed25519 key pair for key rotation
bun run release           # Stage, verify, and activate a new release in Convex
bun run status            # Read-only inspection of active, candidate, and recovery slots
bun run accept            # Retire the recovery slot after confirming active release health
bun run recover           # Forward recovery to the retained recovery release
bun run abort             # Abort an unactivated candidate release and delete staged rows
bun run cleanup           # Delete unreachable archived/aborted artifacts
bun run parity            # Compare active development and production releases
```

The compiler service authenticates every `POST /v1/compile` request with `Authorization: Bearer <PUSTAKA_SERVICE_TOKEN>`. Set `PUSTAKA_SERVICE_TOKEN` before starting it; `PORT` (default `3003`) and `HOST` (default `127.0.0.1`) are optional. In a container deployment, set `HOST=0.0.0.0` so `smeclone/apps/authoring` can reach the service.

## Deploying the compiler service to Render

`apps/service` is a stateless Bun HTTP server with no database, no signing keys, and no Convex or GitHub credentials. It ships as a Docker web service from the root `Dockerfile` (build context = monorepo root, because it imports the `@pustaka/compiler` and `@shoklan/pustaka-contracts` workspaces), described by the `render.yaml` Blueprint.

1. In the Render Dashboard, click **New -> Blueprint** and select this repository (alternatively **New -> Web Service -> Docker**, Dockerfile path `./Dockerfile`, root directory `.`). Render reads `render.yaml`: service `pustaka-service`, plan `starter`, health check `/v1/health`, and `HOST=0.0.0.0`.
2. Set the only secret, `PUSTAKA_SERVICE_TOKEN`, in the dashboard when prompted (it is declared with `sync: false`, so it is never committed). Generate a value locally with:
   ```bash
   openssl rand -hex 32
   ```
3. Click **Deploy**. The image runs `bun --conditions=pustaka-source apps/service/src/server.ts` as the non-root `bun` user; Render injects `PORT` (default `10000`) and requires no other configuration. The Docker build runs `bun install --frozen-lockfile --production`; dev dependencies are not needed at runtime.
4. Verify the deployment (Render gives a `https://<service>.onrender.com` URL):
   ```bash
   curl -sS https://pustaka-service.onrender.com/v1/health
   # {"status":"ok","compilerVersion":"...","rendererManifestHash":"...",...}
   ```
5. Verify an authenticated compile with the minimal payload used by `apps/service/src/__tests__/service.test.ts`:
   ```bash
   curl -sS -X POST https://pustaka-service.onrender.com/v1/compile \
     -H "Authorization: Bearer $PUSTAKA_SERVICE_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"contentKey":"igcse/biology/cie/notes/cells/membranes","locale":"en","rendererDomain":"materials","rawMdx":"## Phospholipid Bilayer\n\nWater <InlineMath math=\"H_2O\" /> moves."}'
   # HTTP 200: {"ok":true,"sourceHash":"...","contentTree":{...},"diagnostics":[]}
   ```
6. Verify fail-closed auth by sending the same request without the token; it must return HTTP 401:
   ```bash
   curl -sS -i -X POST https://pustaka-service.onrender.com/v1/compile \
     -H "Content-Type: application/json" \
     -d '{"contentKey":"igcse/biology/cie/notes/cells/membranes","locale":"en","rendererDomain":"materials","rawMdx":"## Hello"}'
   # HTTP/1.1 401 ... {"ok":false,"diagnostics":[{"code":"UNAUTHORIZED",...}]}
   ```

Use plan `starter` or higher: Render's free plan sleeps after inactivity, and the cold start of the first request exceeds the 10s compile timeout enforced by `smeclone/apps/authoring` (`DEFAULT_COMPILE_TIMEOUT_MS = 10_000`).

Finally, wire the consumer: in the `smeclone` authoring Vercel project, set `PUSTAKA_SERVICE_URL=https://<service>.onrender.com` (no trailing slash; add it to production and preview environments) and `PUSTAKA_SERVICE_TOKEN` to the same secret, then redeploy. Never expose the token as `NEXT_PUBLIC_*`.

Local container check (Docker required):

```bash
docker build -t pustaka-service .
docker run --rm -e PUSTAKA_SERVICE_TOKEN=test -e PORT=10000 -p 10000:10000 pustaka-service
curl -sS http://127.0.0.1:10000/v1/health
```

## Deploying the compiler service to Railway

The same root `Dockerfile` deploys unchanged to Railway, which auto-detects a root `Dockerfile` and uses the monorepo root as the build context. No Railway config file is needed (and none is committed): Railway's `railway.json` / `railway.toml` config-as-code is deprecated and is no longer read for newly created services, so its build/deploy settings are configured in the dashboard instead.

1. Railway Dashboard -> **New Project -> Deploy from GitHub repo** -> `shokstar/pustaka`, branch `main`, root directory `/`. Keep the builder on **Dockerfile**; the build log shows `Using detected Dockerfile!`.
2. In the service's **Variables** tab, add:
   - `HOST=0.0.0.0` (the image already sets this; keep it explicit if you override image env)
   - `PUSTAKA_SERVICE_TOKEN=<output of openssl rand -hex 32>`
   - `PORT=10000` (optional but recommended; Railway injects `PORT` for web services, and this makes the listening port deterministic)

   Do not add signing keys, Convex URLs, GitHub tokens or publication tokens to this service.
3. Under **Settings -> Deploy**, set the health check path to `/v1/health` and the restart policy to **On Failure**, and keep **Serverless / App Sleeping off**. A sleeping container's cold start takes longer than the 10s compile timeout enforced by `smeclone/apps/authoring` (`DEFAULT_COMPILE_TIMEOUT_MS = 10_000`).
4. Under **Settings -> Source -> Watch Paths** (optional), restrict redeploys to `apps/service/**`, `packages/**`, `bun.lock`, `package.json`, `bunfig.toml`, `tsconfig.json`, `Dockerfile` and `.dockerignore`, so corpus-only commits do not restart the compiler.
5. Under **Settings -> Networking -> Public Networking -> Generate Domain**, set the target port to the port in the startup log (`[pustaka-service] Listening on http://0.0.0.0:10000` -> `10000`). Railway provides an HTTPS domain of the form `https://<service>.up.railway.app` (the exact host is shown under Networking and can include a suffix).
6. Verify with the same checks as Render, using the Railway URL:
   ```bash
   export PUSTAKA_SERVICE_URL=https://<service>.up.railway.app

   curl -sS "$PUSTAKA_SERVICE_URL/v1/health"
   # {"status":"ok",...}

   curl -sS -X POST "$PUSTAKA_SERVICE_URL/v1/compile" \
     -H "Authorization: Bearer $PUSTAKA_SERVICE_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"contentKey":"igcse/biology/cie/notes/cells/membranes","locale":"en","rendererDomain":"materials","rawMdx":"## Phospholipid Bilayer\n\nWater <InlineMath math=\"H_2O\" /> moves."}'
   # HTTP 200: {"ok":true,...}

   curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$PUSTAKA_SERVICE_URL/v1/compile" \
     -H "Content-Type: application/json" \
     -d '{"contentKey":"igcse/biology/cie/notes/cells/membranes","locale":"en","rendererDomain":"materials","rawMdx":"## Hello"}'
   # 401
   ```

CLI alternative: after `railway login` and `railway link` (selecting the project/environment), run `railway up` from the repository root and follow progress with `railway logs`.

Then point the consumer at Railway exactly as for Render: in the `smeclone` authoring Vercel project set `PUSTAKA_SERVICE_URL=https://<service>.up.railway.app` (no trailing slash) and `PUSTAKA_SERVICE_TOKEN` to the same secret, and redeploy. Do not keep both the Render and Railway services configured at once.

## Automated Content Releases (`.github/workflows/publish-release.yml`)

Pustaka (`shokstar/pustaka`) publishes corpus updates automatically through GitHub Actions:

- **On pull requests touching `packages/corpus/**`:** runs `validate` (`bun run typecheck && bun run test && bun run check`) under per-PR concurrency (`validate-corpus-<pr>`).
- **On validated same-repo non-draft `authoring/*` PRs targeting `main`:** `auto-merge-and-publish` (serialized under `publish-content-release`) verifies fail-closed that 100% of changed files are static authored files under `packages/corpus/qualifications/**`, squash-merges with `--match-head-commit`, re-verifies the merged commit diff, and runs `check → accept → release`.
- **On direct push/merge to `main` touching `packages/corpus/**` (or manual `workflow_dispatch`):** `publish` runs `bun run check`, retires any prior recovery slot (`bun run accept`), and runs `bun run release` to compile, Ed25519-sign, verify live renderer compatibility, activate the new release in Convex, and invalidate `smeclone`'s Next.js cache (`/api/internal/content/cache`).

Required GitHub Actions secrets on `shokstar/pustaka`: `CONVEX_URL`, `CONTENT_PUBLICATION_TOKEN`, `CONTENT_SIGNING_KEY_ID`, `CONTENT_SIGNING_PRIVATE_KEY`, `SITE_URL`, and `CONTENT_RUNTIME_TOKEN`. Both `bun run release` and `bun run recover` fail closed in CI and `--prod` if `SITE_URL` or `CONTENT_RUNTIME_TOKEN` is missing (local dev without a running web consumer must explicitly pass `-- --allow-skip-consumer-checks`). If a mid-flight release failure leaves `candidateReleaseId` occupied, clear it with `bun run abort` before re-running the workflow (see `docs/PRODUCTION_RUNBOOK.md`).

## Publishing `@shoklan/pustaka-contracts`

1. Bump `version` in `packages/contracts/package.json` and run `bun run typecheck && bun run test && bun run check && bun run verify:consumer`.
2. Push to `main` and trigger **Actions -> Release contracts -> Run workflow** (`.github/workflows/contracts.yml`), which uses the `npm-production` GitHub environment (paired with npm Trusted Publishing for `shokstar/pustaka` or an `NPM_TOKEN` environment secret), attests the archive, publishes to npm with `--provenance`, and creates the `contracts-v<version>` GitHub Release.
3. Update the exact `@shoklan/pustaka-contracts` version across all consuming workspaces in `smeclone` (`apps/web/package.json`, `apps/authoring/package.json`, `packages/content-renderer/package.json`, `packages/contents/package.json`, and `packages/authoring-contracts/package.json`) and run `bun install` so `smeclone/bun.lock` pins the exact npm `sha512` integrity.

## Production Runbook

For full end-to-end production setup, secret ownership, `--prod` cutover, npm OIDC Trusted Publishing setup, and recovery procedures, see [docs/PRODUCTION_RUNBOOK.md](./docs/PRODUCTION_RUNBOOK.md).
