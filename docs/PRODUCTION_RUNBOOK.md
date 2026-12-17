# Pustaka — Production Operations & Release Runbook

This runbook documents everything required to operate, re-provision, or cut over **Pustaka** (`github.com/shokstar/pustaka`) for production content publishing, `@shoklan/pustaka-contracts` npm releases, and the `apps/service` compiler microservice.

> [!CAUTION]
> `CONTENT_SIGNING_PRIVATE_KEY` and `CONTENT_PUBLICATION_TOKEN` belong **exclusively** to Pustaka operator environments and `shokstar/pustaka` GitHub Actions secrets (`CONTENT_PUBLICATION_TOKEN` is also set on Convex). Never copy them into `smeclone`, `apps/authoring`, `apps/web`, or `pustaka/apps/service`.

---

## 1. Automated Corpus Publishing (`.github/workflows/publish-release.yml`)

### Workflow Behavior
- **Pull Requests (`packages/corpus/**`):** Runs `validate` (`bun install --frozen-lockfile`, `bun run typecheck`, `bun run test`, `bun run check`).
- **Auto-Merge & Publish (`authoring/*` PRs from `shokstar/pustaka`):** As soon as `validate` passes on a non-draft same-repo `authoring/*` PR opened by Authoring Studio, `auto-merge-and-publish` squash-merges the PR into `main`, deletes the branch, checks out the merged commit, and runs `check → accept → release` automatically (no manual GitHub merge needed).
- **Direct Pushes / Manual Merges to `main` (`packages/corpus/**`) & `workflow_dispatch`:** Runs `publish` with serialized concurrency (`group: publish-content-release`, `cancel-in-progress: false`):
  1. `bun run check` — offline compile, `content-tree` evaluation, and Ed25519 signature verification before touching Convex.
  2. `bun run accept` — idempotently retires the previous release's retained `recoveryReleaseId` slot so consecutive merges never block on `Cannot stage new release while recovery '...' is retained`.
  3. `bun run release` — verifies live consumer renderer compatibility (`GET ${SITE_URL}/api/internal/content/renderer`), stages signed artifacts & catalog items, proves integrity in Convex, atomically activates the new release (retaining the prior release in `recoveryReleaseId`), and invalidates the consumer cache (`POST ${SITE_URL}/api/internal/content/cache`).

### Required GitHub Actions Secrets (`shokstar/pustaka`)

Switch `gh` to `shokstar` first (`gh auth switch --user shokstar`):

```bash
gh secret set CONVEX_URL -R shokstar/pustaka
gh secret set CONTENT_PUBLICATION_TOKEN -R shokstar/pustaka
gh secret set CONTENT_SIGNING_KEY_ID -R shokstar/pustaka
gh secret set CONTENT_SIGNING_PRIVATE_KEY -R shokstar/pustaka
gh secret set SITE_URL -R shokstar/pustaka
gh secret set CONTENT_RUNTIME_TOKEN -R shokstar/pustaka
```

> [!IMPORTANT]
> - `CONTENT_SIGNING_PRIVATE_KEY` must be a valid Ed25519 PKCS#8 PEM key with real newlines matching the public key registered for `CONTENT_SIGNING_KEY_ID` in `TRUSTED_CONTENT_KEYS`.
> - `CONTENT_PUBLICATION_TOKEN` must match `CONTENT_PUBLICATION_TOKEN` on the target Convex deployment.
> - `CONTENT_RUNTIME_TOKEN` must match `CONTENT_RUNTIME_TOKEN` on the target `smeclone` web app deployment.

### Cutting Over to Formal Convex Production (`--prod`)

When moving `smeclone` from a dev Convex deployment to formal Convex production:
1. Update the secrets above to point at the formal production Convex deployment + production `SITE_URL` + production `CONTENT_RUNTIME_TOKEN` **or** add the `PROD_*` variants (`CONVEX_PROD_URL`, `CONTENT_PROD_PUBLICATION_TOKEN`, `PROD_SITE_URL`, `PROD_CONTENT_RUNTIME_TOKEN`) and pass `-- --prod` to `bun run accept` and `bun run release` in `.github/workflows/publish-release.yml`.
2. Trigger a manual verification run:
   ```bash
   gh workflow run publish-release.yml -R shokstar/pustaka --ref main
   gh run watch -R shokstar/pustaka --exit-status
   ```

### Manual Operator Commands (3-Slot Release Lifecycle)

```bash
bun run status            # Inspect active, candidate, and recovery slots (-- --prod for prod)
bun run check             # Offline compile + Ed25519 verification (zero network mutations)
bun run accept            # Retire recovery slot manually
bun run release           # Compile, sign, stage, prove, activate, and invalidate web cache
bun run recover           # Forward-recover to the retained recoveryReleaseId
bun run abort             # Abort an unactivated candidate release and clean staged rows
bun run cleanup           # Delete unreachable archived/aborted artifacts
bun run parity            # Compare development vs production active release digests
```

---

## 2. Publishing `@shoklan/pustaka-contracts` via npm OIDC Trusted Publishing

### One-Time Setup on GitHub & npm
1. **Package metadata invariant:** `packages/contracts/package.json` must have:
   - `"homepage": "https://github.com/shokstar/pustaka#readme"`
   - `"repository.url": "git+https://github.com/shokstar/pustaka.git"`
   - `"publishConfig": { "access": "public", "provenance": true }`
   *(npm `--provenance` rejects publishes if `repository.url` does not match the GitHub repo running the workflow.)*
2. **GitHub Environment:** Create `npm-production` on `shokstar/pustaka`:
   ```bash
   gh api -X PUT repos/shokstar/pustaka/environments/npm-production
   ```
3. **npm Trusted Publisher:** On https://www.npmjs.com/package/@shoklan/pustaka-contracts/access:
   - Add GitHub Actions Trusted Publisher:
     - **Owner:** `shokstar`
     - **Repository:** `pustaka`
     - **Workflow filename:** `contracts.yml`
     - **Environment:** `npm-production`
     - **Allowed actions:** `npm publish`, `npm stage publish`, `npm dist-tag`
   - **Publishing access:** *"Require two-factor authentication and disallow tokens (recommended)"* (no `NPM_TOKEN` secret needed).
   - **Validation window:** Publish once within 48 hours of creating the Trusted Publisher entry so npm transitions it from *Pending validation* to active.

### Release Procedure for Every Contract Bump
```bash
# 1. Bump version in packages/contracts/package.json
bun run typecheck
bun run test
bun run check
bun run verify:consumer

# 2. Commit & push to shokstar/pustaka main
git add packages/contracts/package.json
git commit -m "release(contracts): bump @shoklan/pustaka-contracts to <version>"
gh auth switch --user shokstar
git push origin main

# 3. Trigger Release contracts workflow (attaches Sigstore attestation + npm provenance + GitHub Release)
gh workflow run contracts.yml -R shokstar/pustaka --ref main
gh run watch -R shokstar/pustaka --exit-status
```

Then in `smeclone`, update the exact version across **all 5** consuming `package.json` files (`apps/web`, `apps/authoring`, `packages/content-renderer`, `packages/contents`, `packages/authoring-contracts`) and run `bun install` so `bun.lock` records the new `sha512` integrity.

---

## 3. Authoring Studio PR Handoff Token

`smeclone/apps/authoring` opens PRs against `shokstar/pustaka` using a repository-scoped Fine-Grained PAT (`GITHUB_PUSTAKA_PR_TOKEN`) owned by **`shokstar`**:
- **Repository access:** Only `shokstar/pustaka`
- **Permissions:** `Contents: Read and write`, `Pull requests: Read and write`
- **Where it lives:** Vercel `authoring` (`Production`, `Preview`, `Development`), `smeclone/apps/authoring/.env.local`, and Doppler `smeclone-authoring` (`dev` & `prd`).

---

## 4. Compiler Service (`apps/service`) Deployment

See [README.md](../README.md#deploying-the-compiler-service-to-render) for Render and Railway steps. Key production invariants:
- Connect Render/Railway to `shokstar/pustaka` (`main`, root `Dockerfile`).
- Use an always-on plan (no cold-start sleep; `apps/authoring` enforces a 10s compile timeout).
- Only set `HOST=0.0.0.0`, `PORT=10000`, and `PUSTAKA_SERVICE_TOKEN` — zero signing keys, Convex URLs, or GitHub tokens.

---

## 5. Multi-Account GitHub CLI Hygiene

```bash
gh auth switch --user shokstar    # Push to shokstar/pustaka or manage its Actions/secrets
gh auth switch --user shoklan14   # Push to shoklan14/smeclone
```
