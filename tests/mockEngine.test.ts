import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ingestOrgans } from "@/lib/galvaniClient";
import { validateReadOnlySql } from "@/lib/mockSql";
import type { OrganFile, OrganFileFormat, OrganFileType } from "@/types/galvani";

function loadCadaverOrgans(id: string): OrganFile[] {
  const dir = path.join(process.cwd(), "public", "cadavers", id);
  const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
  const make = (
    type: OrganFileType,
    format: OrganFileFormat,
    name: string,
  ): OrganFile => {
    const content = read(name);
    return {
      id: `${id}-${type}`,
      name,
      type,
      format,
      sizeBytes: Buffer.byteLength(content),
      content,
      addedAt: "2026-12-03T00:00:00.000Z",
      source: "cadaver",
      cadaverId: id,
    };
  };
  return [
    make("har", "har", "browser.har"),
    make("log", "jsonl", "server.jsonl"),
    make("config", "yaml", "config.yaml"),
  ];
}

describe("mock engine adapter", () => {
  it("hydrates the Black Friday cascade with vitals and config findings", async () => {
    const session = await ingestOrgans(loadCadaverOrgans("black-friday-collapse"), {
      sessionId: "test-black-friday",
    });
    expect(session.requests.length).toBeGreaterThanOrEqual(25);
    expect(session.logs.length).toBeGreaterThanOrEqual(40);
    expect(session.sutures.length).toBeGreaterThan(0);
    expect(session.vitals.length).toBeGreaterThanOrEqual(25);
    expect(
      session.anomalies.some((anomaly) => anomaly.kind === "error-cascade"),
    ).toBe(true);
    expect(
      session.configFindings.some(
        (finding) => finding.ruleId === "db-pool-too-small",
      ),
    ).toBe(true);
  });

  it("scrubs JWT, bearer, and email leaks from the phantom cadaver", async () => {
    const session = await ingestOrgans(loadCadaverOrgans("phantom-token-leak"), {
      sessionId: "test-phantom",
    });
    const kinds = new Set(session.redactions.map((event) => event.kind));
    expect(kinds.has("JWT")).toBe(true);
    expect(kinds.has("BEARER")).toBe(true);
    expect(kinds.has("EMAIL")).toBe(true);
    expect(JSON.stringify(session.logs)).not.toContain(
      "alice.chen@example.com",
    );
    expect(
      session.configFindings.some(
        (finding) => finding.ruleId === "cors-wildcard-credentials",
      ),
    ).toBe(true);
  });

  it("detects the retry storm and produces tachycardia/flatline vitals", async () => {
    const session = await ingestOrgans(loadCadaverOrgans("retry-storm"), {
      sessionId: "test-retry",
    });
    expect(
      session.anomalies.some(
        (anomaly) =>
          anomaly.kind === "retry-storm" ||
          anomaly.kind === "rate-limit-avalanche",
      ),
    ).toBe(true);
    expect(
      session.vitals.some((bucket) => bucket.status === "tachycardia"),
    ).toBe(true);
    expect(session.vitals.some((bucket) => bucket.status === "flatline")).toBe(
      true,
    );
  });

  it("blocks mutating SQL before it reaches the sandbox", () => {
    expect(validateReadOnlySql("DROP TABLE requests")).toContain(
      "READ-ONLY VIOLATION",
    );
    expect(validateReadOnlySql("DELETE FROM logs")).toContain(
      "READ-ONLY VIOLATION",
    );
    expect(validateReadOnlySql("SELECT * FROM requests LIMIT 1")).toBeNull();
    expect(validateReadOnlySql("PRAGMA table_info(requests)")).toBeNull();
  });
});