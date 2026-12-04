import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ingestOrgans } from "@/lib/galvaniClient";
import {
  buildRecommendedPatch,
  simulateTransplant,
} from "@/lib/transplantSimulator";
import type {
  OrganFile,
  OrganFileFormat,
  OrganFileType,
} from "@/types/galvani";

function makeOrgan(
  cadaverId: string,
  type: OrganFileType,
  format: OrganFileFormat,
  name: string,
): OrganFile {
  const content = readFileSync(
    path.join(process.cwd(), "public", "cadavers", cadaverId, name),
    "utf8",
  );
  return {
    id: `${cadaverId}-${type}`,
    name,
    type,
    format,
    sizeBytes: Buffer.byteLength(content),
    content,
    addedAt: "2026-12-03T00:00:00.000Z",
    source: "cadaver",
    cadaverId,
  };
}

function loadCadaver(id: string): OrganFile[] {
  return [
    makeOrgan(id, "har", "har", "browser.har"),
    makeOrgan(id, "log", "jsonl", "server.jsonl"),
    makeOrgan(id, "config", "yaml", "config.yaml"),
  ];
}

describe("single Chrome HAR drop", () => {
  it("ingests a real DevTools HAR on its own without throwing", async () => {
    const har = makeOrgan(
      "black-friday-collapse",
      "har",
      "har",
      "browser.har",
    );
    const session = await ingestOrgans([har], { sessionId: "single-har" });
    expect(session.requests.length).toBeGreaterThanOrEqual(25);
    expect(session.vitals.length).toBeGreaterThan(0);
    expect(session.organs).toHaveLength(1);
  });
});

describe("organ transplant simulator", () => {
  it("collapses the Black Friday 5xx cascade", async () => {
    const session = await ingestOrgans(
      loadCadaver("black-friday-collapse"),
      { sessionId: "transplant-black-friday" },
    );
    const result = simulateTransplant(
      session,
      buildRecommendedPatch(session),
    );

    expect(result.errorsBefore).toBeGreaterThan(0);
    expect(result.errorsAfter).toBe(0);
    expect(result.p95AfterMs).toBeLessThan(300);
    expect(result.survivalAfter).toBe(100);
    expect(result.gitDiff).toContain("pool_size");
    expect(
      result.simulatedVitals.every((bucket) => bucket.status === "healthy"),
    ).toBe(true);
  });

  it("thins the retry storm into healthy traffic", async () => {
    const session = await ingestOrgans(loadCadaver("retry-storm"), {
      sessionId: "transplant-retry",
    });
    const result = simulateTransplant(
      session,
      buildRecommendedPatch(session),
    );

    expect(result.errorsAfter).toBe(0);
    expect(result.p95AfterMs).toBeLessThan(300);
    expect(result.gitDiff).toContain("retry_backoff");
    expect(
      result.simulatedVitals.some(
        (bucket) => bucket.status === "tachycardia",
      ),
    ).toBe(false);
  });

  it("reduces token/CORS exposure for the phantom leak", async () => {
    const session = await ingestOrgans(loadCadaver("phantom-token-leak"), {
      sessionId: "transplant-phantom",
    });
    const result = simulateTransplant(
      session,
      buildRecommendedPatch(session),
    );

    expect(result.leaksBefore).toBeGreaterThan(0);
    expect(result.leaksAfter).toBeLessThan(result.leaksBefore);
    expect(result.gitDiff).toContain("allow_credentials");
  });
});