import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  generateContentKeyPair,
  verifySignedArtifact,
} from "@shoklan/pustaka-contracts";
import { describe, expect, it } from "vitest";
import {
  compilePustakaCorpus,
  resolveImatCorpusDir,
  SUPPORTED_CURRICULA,
  SUPPORTED_EXAM_BOARDS,
} from "./index";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalize(v);
      }
    }
    return out;
  }
  return value;
}

const BASELINE_COMPILED_AT = 1700000000000;

describe("@pustaka/corpus — Multi-Qualification Compiler & IMAT Parity", () => {
  it("exports SUPPORTED_CURRICULA and SUPPORTED_EXAM_BOARDS", () => {
    expect(SUPPORTED_CURRICULA).toEqual(["imat", "igcse", "a-level"]);
    expect(SUPPORTED_EXAM_BOARDS).toEqual(["standard", "cie", "edexcel", "ocr"]);
  });

  it("compiles the live corpus deterministically with 100% IMAT parity against legacy imatDir scan", async () => {
    const pair = generateContentKeyPair("parity_test_v1");
    const bundle = await compilePustakaCorpus({
      privateKey: pair.privateKey,
      keyId: pair.keyId,
      silent: true,
      compiledAt: BASELINE_COMPILED_AT,
    });

    expect(bundle.stats.totalFiles).toBeGreaterThan(0);
    expect(bundle.stats.noteFiles).toBeGreaterThan(0);
    expect(bundle.stats.questionFiles).toBeGreaterThan(0);
    expect(bundle.stats.answerFiles).toBeGreaterThan(0);
    expect(bundle.stagedCatalogItems.length).toBeGreaterThan(0);
    expect(bundle.stagedArtifacts.length).toBeGreaterThan(0);

    for (const artifact of bundle.stagedArtifacts) {
      expect(
        verifySignedArtifact(artifact.signedArtifact, pair.publicKey).success
      ).toBe(true);
    }

    const imatCatalogItems = bundle.stagedCatalogItems.filter(
      (item) => item.curriculum === "imat"
    );
    expect(imatCatalogItems.length).toBeGreaterThan(0);

    const imatArtifactHashes = new Set(
      imatCatalogItems
        .map((item) => item.artifactHash)
        .filter((hash): hash is string => typeof hash === "string" && hash.length > 0)
    );
    const imatSortedHashes = bundle.stagedArtifacts
      .filter((artifact) => imatArtifactHashes.has(artifact.artifactHash))
      .map((artifact) => artifact.artifactHash)
      .sort();
    expect(imatSortedHashes.length).toBeGreaterThan(0);
    expect(imatSortedHashes.length).toBe(imatArtifactHashes.size);

    const catalogDigest = createHash("sha256")
      .update(JSON.stringify(canonicalize(imatCatalogItems)), "utf8")
      .digest("hex");
    const artifactsDigest = createHash("sha256")
      .update(JSON.stringify(imatSortedHashes), "utf8")
      .digest("hex");

    // Legacy imatDir scan option must produce identical deterministic output
    // for the IMAT slice of the live corpus.
    const legacyBundle = await compilePustakaCorpus({
      imatDir: resolveImatCorpusDir(),
      privateKey: pair.privateKey,
      keyId: pair.keyId,
      silent: true,
      compiledAt: BASELINE_COMPILED_AT,
    });
    const legacyCatalogDigest = createHash("sha256")
      .update(
        JSON.stringify(canonicalize(legacyBundle.stagedCatalogItems)),
        "utf8"
      )
      .digest("hex");
    expect(legacyCatalogDigest).toBe(catalogDigest);

    const legacyArtifactsDigest = createHash("sha256")
      .update(
        JSON.stringify(
          legacyBundle.stagedArtifacts.map((a) => a.artifactHash).sort()
        ),
        "utf8"
      )
      .digest("hex");
    expect(legacyArtifactsDigest).toBe(artifactsDigest);
  }, 30_000);

  it("compiles a multi-qualification corpus and isolates questionCount by curriculum and examBoard", async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "pustaka-multi-qual-")
    );
    try {
      const writeFile = (relPath: string, content: string) => {
        const full = path.join(tmpRoot, relPath);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, "utf8");
      };

      // 1. imat/biology/standard (1 note, 2 questions in set-1)
      writeFile(
        "imat/biology/standard/notes/_data/en-material.ts",
        `const BASE_PATH = "/imat/notes/biology/standard";
export const materials = [
  {
    title: "Cell Biology",
    description: "IMAT cells",
    href: \`\${BASE_PATH}/cells\`,
    items: [{ title: "Organelles", href: \`\${BASE_PATH}/cells/organelles\` }],
  },
];`
      );
      writeFile(
        "imat/biology/standard/notes/cells/organelles/en.mdx",
        `export const metadata = { title: "Organelles", subject: "Cell Biology" };\n\n## Mitochondria\n\nATP production.`
      );
      writeFile(
        "imat/biology/standard/try-out/_data/en-material.ts",
        `const BASE_PATH = "/imat/try-out/biology/standard";
export const materials = [
  {
    title: "IMAT Bio Try-Out",
    description: "IMAT bio sets",
    href: BASE_PATH,
    items: [{ title: "IMAT Set 1", href: \`\${BASE_PATH}/set-1\` }],
  },
];`
      );
      for (const q of ["1", "2"]) {
        writeFile(
          `imat/biology/standard/try-out/set-1/${q}/choices.ts`,
          `export const choices = { en: [{ label: "A", value: true }, { label: "B", value: false }] };`
        );
        writeFile(
          `imat/biology/standard/try-out/set-1/${q}/question/en.mdx`,
          `export const metadata = { title: "IMAT Q${q}" };\n\nQuestion ${q}.`
        );
        writeFile(
          `imat/biology/standard/try-out/set-1/${q}/answer/en.mdx`,
          `export const metadata = { title: "IMAT A${q}" };\n\nAnswer ${q}.`
        );
      }

      // 2. igcse/biology/cie (1 note, 1 question in set-1 — shares set-1 slug!)
      writeFile(
        "igcse/biology/cie/notes/_data/en-material.ts",
        `export const materials = [
  {
    title: "Enzymes",
    description: "CIE enzymes",
    href: "/igcse/notes/biology/cie/enzymes",
    items: [{ title: "Active Site", href: "/igcse/notes/biology/cie/enzymes/active-site" }],
  },
];`
      );
      writeFile(
        "igcse/biology/cie/notes/enzymes/active-site/en.mdx",
        `export const metadata = { title: "Active Site" };\n\n## Lock and Key\n\nCatalysis.`
      );
      writeFile(
        "igcse/biology/cie/try-out/_data/en-material.ts",
        `export const materials = [
  {
    title: "IGCSE Bio",
    description: "CIE practice",
    href: "/igcse/try-out/biology/cie",
    items: [{ title: "CIE Set 1", href: "/igcse/try-out/biology/cie/set-1" }],
  },
];`
      );
      writeFile(
        "igcse/biology/cie/try-out/set-1/1/choices.ts",
        `export const choices = { en: [{ label: "Opt 1", value: false }, { label: "Opt 2", value: true }] };`
      );
      writeFile(
        "igcse/biology/cie/try-out/set-1/1/question/en.mdx",
        `export const metadata = { title: "CIE Q1" };\n\nCIE question.`
      );

      // 3. a-level/chemistry/edexcel (1 note)
      writeFile(
        "a-level/chemistry/edexcel/notes/_data/en-material.ts",
        `export const materials = [
  {
    title: "Energetics",
    href: "/a-level/notes/chemistry/edexcel/energetics",
    items: [{ title: "Enthalpy", href: "/a-level/notes/chemistry/edexcel/energetics/enthalpy" }],
  },
];`
      );
      writeFile(
        "a-level/chemistry/edexcel/notes/energetics/enthalpy/en.mdx",
        `export const metadata = { title: "Enthalpy" };\n\n## Hess Law\n\nEnergy conservation.`
      );

      const pair = generateContentKeyPair("multi_qual_v1");
      const bundle = await compilePustakaCorpus({
        qualificationsDir: tmpRoot,
        privateKey: pair.privateKey,
        keyId: pair.keyId,
        silent: true,
        compiledAt: BASELINE_COMPILED_AT,
      });

      for (const art of bundle.stagedArtifacts) {
        expect(verifySignedArtifact(art.signedArtifact, pair.publicKey).success).toBe(
          true
        );
      }

      const byKey = new Map(
        bundle.stagedCatalogItems.map((item) => [item.contentKey, item])
      );

      const imatNotesHub = byKey.get("imat/biology/standard/notes");
      expect(imatNotesHub?.kind).toBe("notes-group");
      expect(imatNotesHub?.curriculum).toBe("imat");
      expect(imatNotesHub?.examBoard).toBe("standard");
      expect(imatNotesHub?.order).toBe(1);

      const igcseNote = byKey.get("igcse/biology/cie/notes/enzymes/active-site");
      expect(igcseNote?.kind).toBe("notes");
      expect(igcseNote?.publicPath).toBe("igcse/notes/biology/cie/enzymes/active-site");
      expect(igcseNote?.parentPath).toBe("igcse/notes/biology/cie/enzymes");
      expect(igcseNote?.curriculum).toBe("igcse");
      expect(igcseNote?.examBoard).toBe("cie");

      const aLevelNote = byKey.get(
        "a-level/chemistry/edexcel/notes/energetics/enthalpy"
      );
      expect(aLevelNote?.kind).toBe("notes");
      expect(aLevelNote?.curriculum).toBe("a-level");
      expect(aLevelNote?.subject).toBe("chemistry");
      expect(aLevelNote?.examBoard).toBe("edexcel");

      const imatSet1 = byKey.get("imat/biology/standard/try-out/set-1");
      expect(imatSet1?.kind).toBe("exercise-list");
      expect(imatSet1?.questionCount).toBe(2);

      const igcseSet1 = byKey.get("igcse/biology/cie/try-out/set-1");
      expect(igcseSet1?.kind).toBe("exercise-list");
      expect(igcseSet1?.questionCount).toBe(1);

      const cieQuestion = byKey.get("igcse/biology/cie/try-out/set-1/1");
      expect(cieQuestion?.kind).toBe("single-exercise");
      expect(cieQuestion?.choices).toEqual([
        { optionKey: "A", label: "Opt 1", isCorrect: false, order: 1 },
        { optionKey: "B", label: "Opt 2", isCorrect: true, order: 2 },
      ]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
