#!/usr/bin/env bun
import {
  executePustakaAbort,
  executePustakaAccept,
  executePustakaCleanup,
  executePustakaDev,
  executePustakaKeygen,
  executePustakaParity,
  executePustakaPublish,
  executePustakaRecover,
  executePustakaStatus,
} from "@pustaka/publisher";

function parseArgs(argv: readonly string[]) {
  const first = argv[0];
  const isCommand =
    first !== undefined &&
    !first.startsWith("-") &&
    [
      "release",
      "publish",
      "status",
      "recover",
      "rollback",
      "accept",
      "abort",
      "check",
      "cleanup",
      "parity",
      "keygen",
      "dev",
    ].includes(first);

  const command = isCommand ? first : "release";
  const rest = isCommand ? argv.slice(1) : argv;

  let batchSize = 30;
  const batchIdx = rest.indexOf("--batch-size");
  if (batchIdx !== -1 && rest[batchIdx + 1]) {
    const parsed = Number.parseInt(rest[batchIdx + 1]!, 10);
    if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 50) {
      batchSize = parsed;
    }
  }

  const releaseIdx =
    rest.indexOf("--release-id") !== -1
      ? rest.indexOf("--release-id")
      : rest.indexOf("--release");
  const releaseId =
    releaseIdx !== -1 && rest[releaseIdx + 1]
      ? rest[releaseIdx + 1]
      : undefined;

  const recoveryIdx = rest.indexOf("--recovery-id");
  const recoveryId =
    recoveryIdx !== -1 && rest[recoveryIdx + 1]
      ? rest[recoveryIdx + 1]
      : undefined;

  const keyIdx = rest.indexOf("--key-id");
  const keyId =
    keyIdx !== -1 && rest[keyIdx + 1] ? rest[keyIdx + 1] : undefined;

  const targetIdx = rest.indexOf("--target");
  const targetArg =
    targetIdx !== -1 && rest[targetIdx + 1] ? rest[targetIdx + 1] : undefined;

  return {
    command,
    dryRun: command === "check" || rest.includes("--dry-run"),
    verifyOnly: rest.includes("--verify-only"),
    prod: rest.includes("--prod") || targetArg === "production",
    allowSkipConsumerChecks: rest.includes("--allow-skip-consumer-checks"),
    batchSize,
    releaseId,
    recoveryId,
    keyId,
    targetReleaseId:
      targetArg === "production" || targetArg === "development"
        ? releaseId
        : (targetArg ?? releaseId),
  };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));

  switch (parsed.command) {
    case "status":
      await executePustakaStatus(parsed.prod);
      break;
    case "parity":
      await executePustakaParity();
      break;
    case "recover":
    case "rollback":
      await executePustakaRecover({
        prod: parsed.prod,
        targetReleaseId: parsed.targetReleaseId,
        allowSkipConsumerChecks: parsed.allowSkipConsumerChecks,
      });
      break;
    case "accept":
      await executePustakaAccept({
        prod: parsed.prod,
        releaseId: parsed.releaseId,
        recoveryId: parsed.recoveryId,
      });
      break;
    case "abort":
      await executePustakaAbort({
        prod: parsed.prod,
        releaseId: parsed.releaseId,
      });
      break;
    case "cleanup":
      await executePustakaCleanup({
        prod: parsed.prod,
      });
      break;
    case "keygen":
      executePustakaKeygen(parsed.keyId);
      break;
    case "dev":
      await executePustakaDev();
      break;
    case "check":
    case "release":
    case "publish":
    default:
      await executePustakaPublish({
        dryRun: parsed.dryRun,
        verifyOnly: parsed.verifyOnly,
        prod: parsed.prod,
        batchSize: parsed.batchSize,
        releaseId: parsed.releaseId,
        recoveryId: parsed.recoveryId,
        allowSkipConsumerChecks: parsed.allowSkipConsumerChecks,
      });
      break;
  }
}

main().catch((err) => {
  console.error("\n[error] Pustaka CLI error:", (err as Error).message || err);
  process.exit(1);
});
