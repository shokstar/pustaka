import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dispatchCacheInvalidation,
  fetchLiveRendererManifest,
  resolveConsumerRuntimeConfig,
} from "./index";

const ENV_KEYS = [
  "CI",
  "GITHUB_ACTIONS",
  "SITE_URL",
  "NEXT_PUBLIC_APP_URL",
  "PROD_SITE_URL",
  "CONTENT_RUNTIME_TOKEN",
  "PROD_CONTENT_RUNTIME_TOKEN",
  "PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS",
] as const;

describe("Pustaka publisher consumer runtime fail-closed checks", () => {
  const savedEnv = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) {
      const prev = savedEnv.get(key);
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });

  it("fails closed in CI and --prod when SITE_URL or CONTENT_RUNTIME_TOKEN is unset, even if allowSkipInDev is true", async () => {
    // --prod must fail closed regardless of allowSkipInDev
    expect(() =>
      resolveConsumerRuntimeConfig(true, { allowSkipInDev: true })
    ).toThrow(/Production releases require PROD_SITE_URL \/ SITE_URL and PROD_CONTENT_RUNTIME_TOKEN \/ CONTENT_RUNTIME_TOKEN/);

    await expect(
      fetchLiveRendererManifest(true, { allowSkipInDev: true })
    ).rejects.toThrow(/Production releases require/);
    await expect(
      dispatchCacheInvalidation("rel_1", true, { allowSkipInDev: true })
    ).rejects.toThrow(/Production releases require/);

    // CI=true must fail closed even on non-prod targets and even if dev skip flag/env is set
    process.env.CI = "true";
    process.env.PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS = "1";
    process.env.SITE_URL = "https://smeclone.vercel.app";
    expect(() =>
      resolveConsumerRuntimeConfig(false, { allowSkipInDev: true })
    ).toThrow(/CI releases require CONTENT_RUNTIME_TOKEN/);

    await expect(
      fetchLiveRendererManifest(false, { allowSkipInDev: true })
    ).rejects.toThrow(/CI releases require CONTENT_RUNTIME_TOKEN/);
    await expect(
      dispatchCacheInvalidation("rel_1", false, { allowSkipInDev: true })
    ).rejects.toThrow(/CI releases require CONTENT_RUNTIME_TOKEN/);
  });

  it("fails closed by default in local dev and only allows skipping with explicit local dev flag", async () => {
    expect(() => resolveConsumerRuntimeConfig(false)).toThrow(
      /--allow-skip-consumer-checks/
    );

    // Explicit opt-in works strictly outside CI and --prod
    expect(
      resolveConsumerRuntimeConfig(false, { allowSkipInDev: true })
    ).toBeNull();
    await expect(
      fetchLiveRendererManifest(false, { allowSkipInDev: true })
    ).resolves.toBeNull();
    await expect(
      dispatchCacheInvalidation("rel_local", false, { allowSkipInDev: true })
    ).resolves.toBeUndefined();

    // Env opt-in also works strictly outside CI and --prod
    process.env.PUSTAKA_ALLOW_SKIP_CONSUMER_CHECKS = "1";
    expect(resolveConsumerRuntimeConfig(false)).toBeNull();
  });

  it("calls live consumer renderer and cache invalidation endpoints when configured", async () => {
    process.env.CI = "true";
    process.env.SITE_URL = "https://smeclone.vercel.app/";
    process.env.CONTENT_RUNTIME_TOKEN = "runtime-secret-token";

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => "ok",
    });
    vi.stubGlobal("fetch", fetchMock);

    await dispatchCacheInvalidation("rel_live_1", false);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://smeclone.vercel.app/api/internal/content/cache",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer runtime-secret-token",
        }),
      })
    );
  });
});
