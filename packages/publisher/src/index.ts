import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACTIVE_SIGNING_KEY_ID,
  ALLOWED_COMPONENTS,
  createRendererManifest,
  generateContentKeyPair,
  generateReleaseId,
  isRendererSuperset,
  type RendererManifest,
  RendererManifestSchema,
  signReleaseManifest,
  verifySignedArtifact,
  verifySignedReleaseManifest,
  verifySigningKeyAgainstRegistry,
} from "@shoklan/pustaka-contracts";
import {
  compilePustakaCorpus,
  resolveQualificationsDir,
} from "@pustaka/corpus";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../..");

export interface PublishOptions {
  dryRun: boolean;
  verifyOnly: boolean;
  prod: boolean;
  batchSize: number;
  releaseId?: string;
  recoveryId?: string;
  targetReleaseId?: string;
  /**
   * Explicitly allows skipping live consumer renderer verification and cache
   * invalidation during local development when `SITE_URL` or
   * `CONTENT_RUNTIME_TOKEN` is unset. Always ignored in `--prod` or `CI=true`.
   */
  allowSkipConsumerChecks?: boolean;
}

export interface ConsumerRuntimeCheckOptions {
  /**
   * Explicitly permits skipping live consumer renderer verification and Next.js
   * cache invalidation during local development when `SITE_URL` or
   * `CONTENT_RUNTIME_TOKEN` is unset. Ignored when `isProd` is true or
   * `CI=true` / `GITHUB_ACTIONS=true` (always fail closed in CI and prod).
   */
  allowSkipInDev?: boolean;
}

/**
 * Loads environment variables strictly from the Pustaka repository root
 * (`.env.local`, `.env`). Never reads sibling consumer repositories.
 */
export function loadWorkspaceEnv(rootDir = ROOT_DIR): void {
  const envFiles = [
    path.resolve(rootDir, ".env.local"),
    path.resolve(rootDir, ".env"),
  ];
  for (const envPath of envFiles) {
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, "utf8");
      const regex = /^([A-Za-z0-9_]+)=(?:"([^"]*)"|'([^']*)'|([^#\r\n]+))/gm;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(content)) !== null) {
        const key = match[1];
        const val = match[2] ?? match[3] ?? match[4]?.trim() ?? "";
        if (key && !process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

export interface ConvexConfig {
  url: string;
  accessToken?: string;
  publicationToken?: string;
}

/**
 * Resolves explicit Convex deployment configuration from environment variables.
 * Never embeds hardcoded deployment URLs or credentials.
 */
export function getConvexConfig(isProd: boolean): ConvexConfig | null {
  const url = isProd
    ? process.env.CONVEX_PROD_URL
    : process.env.CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL;

  if (!url) return null;

  let accessToken = isProd
    ? process.env.CONVEX_PROD_AUTH_TOKEN || process.env.CONVEX_AUTH_TOKEN
    : process.env.CONVEX_AUTH_TOKEN;

  if (!accessToken) {
    const homeDir = process.env.HOME || process.env.USERPROFILE || "";
    const homeConfig = path.join(homeDir, ".convex", "config.json");
    if (fs.existsSync(homeConfig)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(homeConfig, "utf8"));
        accessToken = parsed.accessToken;
      } catch {
        // ignore missing or unreadable local convex config
      }
    }
  }

  const publicationToken = isProd
    ? process.env.CONTENT_PROD_PUBLICATION_TOKEN ||
      process.env.CONTENT_PUBLICATION_TOKEN
    : process.env.CONTENT_PUBLICATION_TOKEN;

  return { url, accessToken, publicationToken };
}

/** Reads the exact 40-character Git commit SHA of the Pustaka checkout. */
export function readGitSourceRevision(
  rootDir = ROOT_DIR,
  requireClean = false
): string {
  try {
    if (requireClean) {
      const dirty = execFileSync("git", ["status", "--porcelain"], {
        cwd: rootDir,
        encoding: "utf8",
      }).trim();
      if (dirty.length > 0) {
        throw new Error(
          "Production publication requires a clean Git checkout. Commit or stash working-tree changes first."
        );
      }
    }
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
    }).trim();
    if (/^[a-f0-9]{40}$/.test(sha)) {
      return sha;
    }
  } catch (err) {
    if (requireClean) {
      throw err;
    }
  }
  return "working-tree";
}

export async function runConvexMutation(
  config: ConvexConfig,
  functionPath: string,
  args: Record<string, unknown>
): Promise<any> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.accessToken) {
    headers.Authorization = `Convex ${config.accessToken}`;
  }

  const payloadArgs = config.publicationToken
    ? { ...args, publicationToken: config.publicationToken }
    : args;

  const response = await fetch(`${config.url.replace(/\/+$/, "")}/api/mutation`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      path: functionPath,
      args: payloadArgs,
      format: "json",
    }),
  });

  const json = (await response.json()) as any;
  if (json.status !== "success") {
    throw new Error(
      `Convex mutation '${functionPath}' failed: ${json.errorMessage || JSON.stringify(json)}`
    );
  }
  return json.value;
}

export async function runConvexQuery(
  config: ConvexConfig,
  functionPath: string,
  args: Record<string, unknown> = {}
): Promise<any> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.accessToken) {
    headers.Authorization = `Convex ${config.accessToken}`;
  }

  const response = await fetch(`${config.url.replace(/\/+$/, "")}/api/query`, {
    method: "POST",
    headers,
    body: JSON.stringify({ path: functionPath, args, format: "json" }),
  });

  const json = (await response.json()) as any;
  if (json.status !== "success") {
    throw new Error(
      `Convex query '${functionPath}' failed: ${json.errorMessage || JSON.stringify(json)}`
    );
  }
  return json.value;
}

/**
 * Resolves `SITE_URL` and `CONTENT_RUNTIME_TOKEN` for live consumer renderer
 * parity verification and Next.js Cache Components invalidation.
 *
 * Fails closed whenever `isProd` or CI (`CI=true`/`1` or `GITHUB_ACTIONS=true`)
 * is active, and by default in local dev unless the operator explicitly opts in
 * via `--allow-skip-consumer-checks` (`allowSkipInDev: true`) or
 * `PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS=1`.
 */
export function resolveConsumerRuntimeConfig(
  isProd: boolean,
  options: ConsumerRuntimeCheckOptions = {}
): { siteUrl: string; token: string } | null {
  const siteUrl = (
    isProd
      ? process.env.PROD_SITE_URL || process.env.SITE_URL
      : process.env.SITE_URL || process.env.NEXT_PUBLIC_APP_URL
  )?.trim();
  const token = (
    isProd
      ? process.env.PROD_CONTENT_RUNTIME_TOKEN ||
        process.env.CONTENT_RUNTIME_TOKEN
      : process.env.CONTENT_RUNTIME_TOKEN
  )?.trim();

  if (siteUrl && token) {
    return { siteUrl, token };
  }

  const isCi =
    process.env.CI === "true" ||
    process.env.CI === "1" ||
    process.env.GITHUB_ACTIONS === "true";

  const canSkipInLocalDev =
    !isProd &&
    !isCi &&
    (options.allowSkipInDev === true ||
      process.env.PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS === "1");

  if (canSkipInLocalDev) {
    return null;
  }

  const missingVars = [
    !siteUrl ? (isProd ? "PROD_SITE_URL / SITE_URL" : "SITE_URL") : null,
    !token
      ? isProd
        ? "PROD_CONTENT_RUNTIME_TOKEN / CONTENT_RUNTIME_TOKEN"
        : "CONTENT_RUNTIME_TOKEN"
      : null,
  ].filter(Boolean);

  const scopeLabel = isProd
    ? "Production releases"
    : isCi
      ? "CI releases"
      : "Live releases";
  const devHint =
    !isProd && !isCi
      ? " For local development without a running web consumer, pass --allow-skip-consumer-checks (or set PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS=1)."
      : "";

  throw new Error(
    `${scopeLabel} require ${missingVars.join(" and ")} for live consumer renderer verification and Next.js cache invalidation.${devHint}`
  );
}

/**
 * Fetches the live deployed consumer renderer manifest (ADR 0002 step 5).
 * Fails closed when `SITE_URL` or `CONTENT_RUNTIME_TOKEN` is missing in
 * `--prod` or CI runs (skipping is gated behind an explicit local dev flag).
 */
export async function fetchLiveRendererManifest(
  isProd: boolean,
  options: ConsumerRuntimeCheckOptions = {}
): Promise<RendererManifest | null> {
  const runtimeConfig = resolveConsumerRuntimeConfig(isProd, options);
  if (!runtimeConfig) {
    console.log(
      "[info] Live renderer manifest check skipped (--allow-skip-consumer-checks in local dev)."
    );
    return null;
  }

  const endpoint = `${runtimeConfig.siteUrl.replace(/\/+$/, "")}/api/internal/content/renderer`;
  const res = await fetch(endpoint, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${runtimeConfig.token}`,
    },
  });

  if (!res.ok) {
    throw new Error(
      `Live renderer manifest check at ${endpoint} failed with HTTP ${res.status}: ${await res.text()}`
    );
  }

  const body = await res.json();
  return RendererManifestSchema.parse(body);
}

export async function dispatchCacheInvalidation(
  releaseId: string,
  isProd: boolean,
  options: ConsumerRuntimeCheckOptions = {}
): Promise<void> {
  const runtimeConfig = resolveConsumerRuntimeConfig(isProd, options);
  if (!runtimeConfig) {
    console.log(
      "[info] Cache invalidation webhook skipped (--allow-skip-consumer-checks in local dev)."
    );
    return;
  }

  const endpoint = `${runtimeConfig.siteUrl.replace(/\/+$/, "")}/api/internal/content/cache`;
  console.log(`[cache] Dispatching invalidation to ${endpoint}...`);
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${runtimeConfig.token}`,
    },
    body: JSON.stringify({ releaseId, scope: "all" }),
  });

  if (res.ok) {
    console.log("[ok] Next.js cache successfully invalidated.");
  } else {
    throw new Error(
      `Cache invalidation returned HTTP ${res.status}: ${await res.text()}`
    );
  }
}

/**
 * Executes the Pustaka publication pipeline (Nakafa ADR 0001 & ADR 0002):
 * 1. Verifies signing key against TRUSTED_CONTENT_KEYS before network IO (live runs)
 * 2. Compiles authored MDX into zero-legacy `content-tree` artifacts
 * 3. Verifies 100% of domain-separated Ed25519 artifact signatures locally
 * 4. Signs the ReleaseManifest envelope (`nakafa.aksara.content-release`)
 * 5. Stages candidate release envelope, content-addressed artifacts, and catalog items
 * 6. Runs Convex verification proof gate (`verifyReleaseProof`)
 * 7. Re-verifies live consumer renderer compatibility before atomic activation
 * 8. Atomically activates candidate release and retains recovery inverse
 * 9. Dispatches Next.js Cache Components invalidation
 */
export async function executePustakaPublish(
  options: PublishOptions
): Promise<void> {
  const startTime = Date.now();
  loadWorkspaceEnv();
  const qualificationsDir = resolveQualificationsDir();

  console.log("===============================================================");
  console.log("      Pustaka - Content Publication Pipeline                   ");
  console.log("      Signed content-tree & Recoverable Release Standard       ");
  console.log("===============================================================");
  console.log(`Corpus Directory: ${qualificationsDir}`);
  console.log(`Dry Run: ${options.dryRun ? "YES" : "NO"}`);
  console.log(`Environment: ${options.prod ? "PRODUCTION" : "DEVELOPMENT"}`);
  console.log(`Batch Size: ${options.batchSize}`);

  const sourceRevision = readGitSourceRevision(
    ROOT_DIR,
    options.prod && !options.dryRun
  );
  console.log(`Source Revision: ${sourceRevision}`);

  const keyId = process.env.CONTENT_SIGNING_KEY_ID || ACTIVE_SIGNING_KEY_ID;
  let privateKey = process.env.CONTENT_SIGNING_PRIVATE_KEY;
  let publicKey = process.env.CONTENT_SIGNING_PUBLIC_KEY;

  if (options.dryRun && !privateKey) {
    const ephemeral = generateContentKeyPair(keyId);
    privateKey = ephemeral.privateKey;
    publicKey = ephemeral.publicKey;
    console.log(
      `[dry-run] Generated ephemeral Ed25519 key pair for offline verification (keyId=${keyId}).`
    );
  } else {
    if (!privateKey) {
      throw new Error(
        "Missing CONTENT_SIGNING_PRIVATE_KEY. Live publication requires an injected Ed25519 PKCS#8 private key matching TRUSTED_CONTENT_KEYS."
      );
    }
    const registryCheck = verifySigningKeyAgainstRegistry({
      privateKey,
      keyId,
    });
    if (!registryCheck.success) {
      if (options.prod || !publicKey) {
        throw new Error(
          `Signing key registry check failed: ${registryCheck.error}`
        );
      }
      console.warn(
        `[warn] Development override: ${registryCheck.error} Using explicit CONTENT_SIGNING_PUBLIC_KEY.`
      );
    } else {
      publicKey = registryCheck.publicKeyPem;
      console.log(
        `[ok] Verified Ed25519 signing key '${keyId}' matches TRUSTED_CONTENT_KEYS.`
      );
    }
  }

  const { stagedArtifacts, stagedCatalogItems } = await compilePustakaCorpus({
    qualificationsDir,
    privateKey,
    keyId,
  });

  console.log(
    "\nVerifying domain-separated Ed25519 signatures for all content-tree artifacts..."
  );
  let verifiedCount = 0;
  for (const art of stagedArtifacts) {
    const res = verifySignedArtifact(art.signedArtifact, publicKey!);
    if (!res.success) {
      throw new Error(
        `Artifact verification failed for ${art.signedArtifact.payload.contentKey}: ${res.error}`
      );
    }
    verifiedCount++;
  }
  console.log(
    `[ok] 100% of ${verifiedCount} unique content-tree artifacts passed Ed25519 & integrity checks.`
  );

  const releaseId = options.releaseId ?? generateReleaseId();
  const sortedHashes = stagedArtifacts.map((a) => a.artifactHash).sort();
  const manifestHash = createHash("sha256")
    .update(JSON.stringify(sortedHashes), "utf8")
    .digest("hex");
  const expectedRenderer = createRendererManifest(ALLOWED_COMPONENTS);
  const rendererManifestHash = expectedRenderer.manifestHash;

  console.log("\nGenerated Pustaka Release Envelope:");
  console.log(`- Release ID: ${releaseId}`);
  console.log(`- Artifact Format: content-tree`);
  console.log(`- Source Revision: ${sourceRevision}`);
  console.log(`- Total Catalog Items: ${stagedCatalogItems.length}`);
  console.log(`- Unique Content-Addressed Artifacts: ${stagedArtifacts.length}`);
  console.log(`- Manifest Digest: ${manifestHash.slice(0, 16)}...`);
  console.log(`- Renderer Manifest Digest: ${rendererManifestHash.slice(0, 16)}...`);
  console.log(`- Active Locales: ["en"]`);

  if (options.dryRun) {
    const dryManifest = {
      releaseId,
      manifestHash,
      baseReleaseId: null,
      sourceRevision,
      status: "staged" as const,
      sequence: 0,
      itemCount: stagedCatalogItems.length,
      locales: ["en" as const],
      rendererManifestHash,
      createdAt: Date.now(),
    };
    const signedRelease = signReleaseManifest(dryManifest, privateKey, keyId);
    const verifiedRelease = verifySignedReleaseManifest(
      signedRelease,
      publicKey!
    );
    if (!verifiedRelease.success) {
      throw new Error(
        `Signed release manifest verification failed: ${verifiedRelease.error}`
      );
    }
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(
      `\n[ok] Pustaka offline check completed successfully in ${duration}s! (0 remote mutations)`
    );
    return;
  }

  const convexConfig = getConvexConfig(options.prod);
  if (!convexConfig) {
    throw new Error(
      options.prod
        ? "Missing CONVEX_PROD_URL for production publication."
        : "Missing CONVEX_URL for development publication. Set CONVEX_URL in pustaka/.env.local or run `bun run check`."
    );
  }

  console.log(`\nConnecting to Convex at ${convexConfig.url}...`);

  let baseReleaseId: string | null = null;
  let nextSequence = 1;
  const activeData = await runConvexQuery(
    convexConfig,
    "contentRelease/queries:getActiveRelease"
  );
  if (activeData?.head) {
    if (activeData.head.candidateReleaseId) {
      throw new Error(
        `Cannot stage new release: candidate slot is occupied by '${activeData.head.candidateReleaseId}'. Run 'bun run abort' first.`
      );
    }
    if (activeData.head.recoveryReleaseId) {
      throw new Error(
        `Cannot stage new release while recovery '${activeData.head.recoveryReleaseId}' is retained. Run 'bun run accept -- --release-id ${activeData.head.activeReleaseId} --recovery-id ${activeData.head.recoveryReleaseId}' first.`
      );
    }
    baseReleaseId = activeData.head.activeReleaseId;
    nextSequence = (activeData.head.sequence ?? 0) + 1;
  }
  console.log(
    `- Current Active Release Base: ${baseReleaseId ?? "(none - genesis release)"}`
  );

  const liveRenderer = await fetchLiveRendererManifest(options.prod, {
    allowSkipInDev: options.allowSkipConsumerChecks,
  });
  if (liveRenderer) {
    if (!isRendererSuperset(liveRenderer, expectedRenderer)) {
      throw new Error(
        `Live consumer renderer at ${liveRenderer.manifestHash} does not support all required Pustaka components/domains.`
      );
    }
    console.log(
      `[ok] Verified live consumer renderer manifest (${liveRenderer.manifestHash.slice(0, 16)}...).`
    );
  }

  const releaseManifest = {
    releaseId,
    manifestHash,
    baseReleaseId,
    sourceRevision,
    status: "staged" as const,
    sequence: nextSequence,
    itemCount: stagedCatalogItems.length,
    locales: ["en" as const],
    rendererManifestHash,
    createdAt: Date.now(),
  };

  const signedRelease = signReleaseManifest(releaseManifest, privateKey, keyId);
  const releaseVerify = verifySignedReleaseManifest(signedRelease, publicKey!);
  if (!releaseVerify.success) {
    throw new Error(
      `Signed release envelope self-check failed: ${releaseVerify.error}`
    );
  }

  console.log("Staging signed candidate release envelope...");
  await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/stage:stageRelease",
    {
      releaseId,
      manifestHash,
      baseReleaseId,
      sourceRevision,
      keyId,
      releaseEnvelopeJson: JSON.stringify(signedRelease),
      itemCount: stagedCatalogItems.length,
      locales: ["en"],
      rendererManifestHash,
    }
  );

  console.log(
    `Staging ${stagedArtifacts.length} content-tree artifacts in batches of ${options.batchSize}...`
  );
  for (let i = 0; i < stagedArtifacts.length; i += options.batchSize) {
    const chunk = stagedArtifacts.slice(i, i + options.batchSize).map((a) => ({
      artifactHash: a.artifactHash,
      artifactJson: a.artifactJson,
    }));
    await runConvexMutation(
      convexConfig,
      "contentRelease/mutations/stage:stageArtifactsBatch",
      { artifacts: chunk }
    );
    process.stdout.write(
      `\r- Artifacts staged: ${Math.min(i + options.batchSize, stagedArtifacts.length)} / ${stagedArtifacts.length}`
    );
  }
  console.log("");

  console.log(
    `Staging ${stagedCatalogItems.length} catalog items in batches of ${options.batchSize}...`
  );
  for (let i = 0; i < stagedCatalogItems.length; i += options.batchSize) {
    const chunk = stagedCatalogItems
      .slice(i, i + options.batchSize)
      .map((item) => ({
        contentKey: item.contentKey,
        locale: item.locale,
        publicPath: item.publicPath,
        kind: item.kind,
        curriculum: item.curriculum,
        subject: item.subject,
        examBoard: item.examBoard,
        mode: item.mode,
        title: item.title,
        description: item.description,
        chapterTitle: item.chapterTitle,
        headingsJson: JSON.stringify(item.headings),
        artifactHash: item.artifactHash,
        choicesJson: item.choices ? JSON.stringify(item.choices) : undefined,
        questionCount: item.questionCount,
        order: item.order,
        parentPath: item.parentPath,
      }));
    await runConvexMutation(
      convexConfig,
      "contentRelease/mutations/stage:stageCatalogBatch",
      { releaseId, items: chunk }
    );
    process.stdout.write(
      `\r- Catalog items staged: ${Math.min(i + options.batchSize, stagedCatalogItems.length)} / ${stagedCatalogItems.length}`
    );
  }
  console.log("");

  console.log("Executing Convex verification proof mutation...");
  const verifyRes = await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/verify:verifyReleaseProof",
    {
      releaseId,
      supportedComponents: [...ALLOWED_COMPONENTS],
      rendererManifestHash,
    }
  );
  console.log(
    `[ok] Verification passed! Verified items: ${verifyRes.verifiedItems}, release status: 'verified'.`
  );

  if (options.verifyOnly) {
    console.log("Stopping after verification as requested (--verify-only).");
    return;
  }

  console.log("Activating verified release in contentHeads...");
  const actRes = await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/activate:activateRelease",
    { releaseId }
  );

  await dispatchCacheInvalidation(releaseId, options.prod, {
    allowSkipInDev: options.allowSkipConsumerChecks,
  });

  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log("\n===============================================================");
  console.log(`[ok] Pustaka Release Published & Activated in ${duration}s!`);
  console.log(`- Active Release ID: ${actRes.releaseId}`);
  console.log(
    `- Retained Inverse Recovery ID: ${actRes.recoveryReleaseId ?? "(none - genesis)"}`
  );
  console.log(`- Sequence: ${actRes.sequence}`);
  console.log("===============================================================");
}

/**
 * Read-only `status` command inspecting `active`, `candidate`, and `recovery` release slots.
 */
export async function executePustakaStatus(isProd: boolean): Promise<void> {
  loadWorkspaceEnv();
  const convexConfig = getConvexConfig(isProd);
  if (!convexConfig) {
    throw new Error(
      isProd
        ? "Missing CONVEX_PROD_URL in environment."
        : "Missing CONVEX_URL in environment."
    );
  }

  const statusData = await runConvexQuery(
    convexConfig,
    "contentRelease/queries:getActiveRelease"
  );

  console.log("===============================================================");
  console.log(
    `      Pustaka - Authoritative Release Status (${isProd ? "PROD" : "DEV"})`
  );
  console.log("===============================================================");
  if (!statusData || !statusData.head) {
    console.log("Active Slot:    (empty)");
    console.log("Candidate Slot: (empty)");
    console.log("Recovery Slot:  (empty)");
    return;
  }

  console.log(`Active Slot:    ${statusData.head.activeReleaseId}`);
  console.log(
    `Candidate Slot: ${statusData.head.candidateReleaseId ?? "(none)"}`
  );
  console.log(
    `Recovery Slot:  ${statusData.head.recoveryReleaseId ?? "(none)"}`
  );
  console.log(`Sequence:       ${statusData.head.sequence}`);
  if (statusData.release) {
    console.log(`Status:         ${statusData.release.status}`);
    console.log(`Source Rev:     ${statusData.release.sourceRevision ?? "(unknown)"}`);
    console.log(`Item Count:     ${statusData.release.itemCount}`);
    console.log(`Locales:        ${JSON.stringify(statusData.release.locales)}`);
    console.log(
      `Manifest Hash:  ${statusData.release.manifestHash.slice(0, 16)}...`
    );
    console.log(
      `Renderer Hash:  ${statusData.release.rendererManifestHash.slice(0, 16)}...`
    );
  }
}

/**
 * Read-only `parity` command comparing active releases between development and
 * production Convex targets (ADR 0002 parity gate).
 */
export async function executePustakaParity(): Promise<void> {
  loadWorkspaceEnv();
  const devConfig = getConvexConfig(false);
  const prodConfig = getConvexConfig(true);
  if (!devConfig || !prodConfig) {
    throw new Error(
      "Parity check requires both CONVEX_URL (development) and CONVEX_PROD_URL (production)."
    );
  }

  const [devStatus, prodStatus] = await Promise.all([
    runConvexQuery(devConfig, "contentRelease/queries:getActiveRelease"),
    runConvexQuery(prodConfig, "contentRelease/queries:getActiveRelease"),
  ]);

  if (!devStatus?.release || !prodStatus?.release) {
    throw new Error(
      "Parity failed: one or both targets do not have an active release."
    );
  }

  const mismatches: string[] = [];
  if (devStatus.release.manifestHash !== prodStatus.release.manifestHash) {
    mismatches.push(
      `manifestHash differs (dev=${devStatus.release.manifestHash}, prod=${prodStatus.release.manifestHash})`
    );
  }
  if (
    devStatus.release.rendererManifestHash !==
    prodStatus.release.rendererManifestHash
  ) {
    mismatches.push(
      `rendererManifestHash differs (dev=${devStatus.release.rendererManifestHash}, prod=${prodStatus.release.rendererManifestHash})`
    );
  }
  if (devStatus.release.itemCount !== prodStatus.release.itemCount) {
    mismatches.push(
      `itemCount differs (dev=${devStatus.release.itemCount}, prod=${prodStatus.release.itemCount})`
    );
  }
  if (
    JSON.stringify([...devStatus.release.locales].sort()) !==
    JSON.stringify([...prodStatus.release.locales].sort())
  ) {
    mismatches.push(
      `locales differ (dev=${JSON.stringify(devStatus.release.locales)}, prod=${JSON.stringify(prodStatus.release.locales)})`
    );
  }
  if (
    devStatus.release.sourceRevision &&
    prodStatus.release.sourceRevision &&
    devStatus.release.sourceRevision !== prodStatus.release.sourceRevision
  ) {
    mismatches.push(
      `sourceRevision differs (dev=${devStatus.release.sourceRevision}, prod=${prodStatus.release.sourceRevision})`
    );
  }

  if (mismatches.length > 0) {
    throw new Error(`Parity check FAILED:\n- ${mismatches.join("\n- ")}`);
  }

  console.log("[ok] Parity verified between development and production!");
  console.log(`- Manifest Hash: ${prodStatus.release.manifestHash}`);
  console.log(`- Item Count:    ${prodStatus.release.itemCount}`);
  console.log(`- Renderer Hash: ${prodStatus.release.rendererManifestHash}`);
}

/**
 * Forward recovery (`recover`) activating the retained recovery release.
 */
export async function executePustakaRecover(options: {
  prod: boolean;
  targetReleaseId?: string;
  allowSkipConsumerChecks?: boolean;
}): Promise<void> {
  const startTime = Date.now();
  loadWorkspaceEnv();

  console.log("===============================================================");
  console.log("      Pustaka - Forward Recovery Utility (ADR 0002)            ");
  console.log("===============================================================");
  console.log(`Environment: ${options.prod ? "PRODUCTION" : "DEVELOPMENT"}`);

  const convexConfig = getConvexConfig(options.prod);
  if (!convexConfig) {
    throw new Error(
      options.prod
        ? "Missing CONVEX_PROD_URL in environment."
        : "Missing CONVEX_URL in environment."
    );
  }

  const activeData = await runConvexQuery(
    convexConfig,
    "contentRelease/queries:getActiveRelease"
  );

  if (!activeData?.head?.activeReleaseId) {
    throw new Error("No active content release found in Convex.");
  }

  const currentReleaseId = activeData.head.activeReleaseId;
  const recoveryReleaseId = activeData.head.recoveryReleaseId;

  console.log(`- Current Active Release: ${currentReleaseId}`);
  console.log(`- Retained Recovery Release: ${recoveryReleaseId ?? "none"}`);

  if (!options.targetReleaseId && !recoveryReleaseId) {
    throw new Error(
      "Cannot recover: No retained recovery release recorded in contentHeads."
    );
  }

  console.log("\nTriggering atomic recovery mutation...");
  const rollbackRes = await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/rollback:rollbackActiveRelease",
    { targetReleaseId: options.targetReleaseId }
  );

  await dispatchCacheInvalidation(rollbackRes.activeReleaseId, options.prod, {
    allowSkipInDev: options.allowSkipConsumerChecks,
  });

  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  console.log("\n===============================================================");
  console.log(`[ok] Forward Recovery Successful in ${duration}s!`);
  console.log(`- New Active Release: ${rollbackRes.activeReleaseId}`);
  console.log(`- Retained Inverse:   ${rollbackRes.rolledBackFrom}`);
  console.log(`- Sequence:           ${rollbackRes.sequence}`);
  console.log("===============================================================");
}

/**
 * Explicit healthy release acceptance (`accept`), retiring the retained recovery slot.
 */
export async function executePustakaAccept(options: {
  prod: boolean;
  releaseId?: string;
  recoveryId?: string;
}): Promise<void> {
  loadWorkspaceEnv();
  const convexConfig = getConvexConfig(options.prod);
  if (!convexConfig) {
    throw new Error("Convex URL not configured.");
  }

  const res = await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/activate:acceptActiveRelease",
    {
      releaseId: options.releaseId,
      recoveryId: options.recoveryId,
    }
  );
  console.log(
    `[ok] Accepted active release '${res.activeReleaseId}' (cleared retained recovery '${res.clearedRecoveryId ?? "none"}').`
  );
}

/**
 * Aborts an unactivated staged candidate release and cleans up its staged catalog rows.
 */
export async function executePustakaAbort(options: {
  prod: boolean;
  releaseId?: string;
}): Promise<void> {
  loadWorkspaceEnv();
  const convexConfig = getConvexConfig(options.prod);
  if (!convexConfig) {
    throw new Error("Convex URL not configured.");
  }

  let deletedCatalogRows = 0;
  let abortedReleaseId: string | null = null;
  let hasMore = true;

  while (hasMore) {
    const res = await runConvexMutation(
      convexConfig,
      "contentRelease/mutations/activate:abortCandidateRelease",
      {
        releaseId: options.releaseId,
      }
    );
    abortedReleaseId = res.abortedReleaseId;
    deletedCatalogRows += res.deletedCatalogRows ?? 0;
    hasMore = Boolean(res.hasMore);
  }

  console.log(
    `[ok] Aborted candidate release '${abortedReleaseId ?? "none"}' (deleted ${deletedCatalogRows} staged catalog rows).`
  );
}

/**
 * Deletes unreachable artifacts belonging to neither active, candidate, nor recovery releases.
 */
export async function executePustakaCleanup(options: {
  prod: boolean;
}): Promise<void> {
  loadWorkspaceEnv();
  const convexConfig = getConvexConfig(options.prod);
  if (!convexConfig) {
    throw new Error("Convex URL not configured.");
  }

  const res = await runConvexMutation(
    convexConfig,
    "contentRelease/mutations/activate:cleanupUnreachableArtifacts",
    {}
  );
  console.log(
    `[ok] Retention cleanup deleted ${res.deletedArtifacts} unreachable artifacts (preserved ${res.retainedArtifacts} active/candidate/recovery artifacts).`
  );
}

/**
 * Generates a fresh Ed25519 signing key pair for one-step key rotation (ADR 0001).
 */
export function executePustakaKeygen(keyId?: string): void {
  const id = keyId ?? ACTIVE_SIGNING_KEY_ID;
  const pair = generateContentKeyPair(id);
  console.log("===============================================================");
  console.log(`Generated Ed25519 Signing Key Pair (keyId: ${pair.keyId})`);
  console.log("===============================================================");
  console.log("\n1. Public Key (SPKI PEM -> TRUSTED_CONTENT_KEYS in @shoklan/pustaka-contracts):");
  console.log(pair.publicKey);
  console.log("2. Private Key (PKCS#8 PEM -> CONTENT_SIGNING_PRIVATE_KEY secret, NEVER commit):");
  console.log(pair.privateKey);
}

/**
 * Development watch loop: recompiles and verifies the corpus offline whenever an authored file changes.
 */
export async function executePustakaDev(): Promise<void> {
  const qualificationsDir = resolveQualificationsDir();
  console.log(`[dev] Running initial offline check for ${qualificationsDir}...`);
  await executePustakaPublish({
    dryRun: true,
    verifyOnly: false,
    prod: false,
    batchSize: 30,
  });

  console.log(`[dev] Watching ${qualificationsDir} for authored changes (Ctrl+C to stop)...`);
  let timer: ReturnType<typeof setTimeout> | null = null;
  fs.watch(qualificationsDir, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      console.log(`\n[dev] Change detected: ${filename} — re-checking corpus...`);
      executePustakaPublish({
        dryRun: true,
        verifyOnly: false,
        prod: false,
        batchSize: 30,
      }).catch((err) => {
        console.error("[dev] Check failed:", (err as Error).message);
      });
    }, 300);
  });
}
