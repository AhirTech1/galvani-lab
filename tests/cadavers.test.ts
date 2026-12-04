import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { CADAVER_IDS, type CadaverManifest } from "@/types/galvani";

const publicDir = path.join(process.cwd(), "public");
const manifest = JSON.parse(
  readFileSync(path.join(publicDir, "cadavers", "index.json"), "utf8"),
) as CadaverManifest;

describe("cadaver manifest", () => {
  it("lists the three pre-loaded incidents", () => {
    expect(manifest.cadavers.map((cadaver) => cadaver.id).sort()).toEqual(
      [...CADAVER_IDS].sort(),
    );
  });
});

describe.each(manifest.cadavers)("cadaver $id", (bundle) => {
  const har = JSON.parse(
    readFileSync(path.join(publicDir, bundle.files.har), "utf8"),
  );
  const logs = readFileSync(path.join(publicDir, bundle.files.logs), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

  it("has a populated HAR and server log stream", () => {
    expect(har.log.entries.length).toBeGreaterThanOrEqual(25);
    expect(logs.length).toBeGreaterThanOrEqual(40);
  });

  it("correlates every HAR x-request-id with server logs", () => {
    const logRequestIds = new Set(
      logs.map((log) => log["x-request-id"]).filter(Boolean),
    );
    const harRequestIds = new Set<string>();
    for (const entry of har.log.entries) {
      for (const header of entry.request.headers) {
        if (String(header.name).toLowerCase() === "x-request-id") {
          harRequestIds.add(header.value);
        }
      }
    }
    expect(harRequestIds.size).toBeGreaterThan(0);
    for (const requestId of harRequestIds) {
      expect(logRequestIds.has(requestId)).toBe(true);
    }
  });

  it("overlaps HAR and log timestamps across a 25-40 second window", () => {
    const harEpochs = har.log.entries.map(
      (entry: { startedDateTime: string }) =>
        Date.parse(entry.startedDateTime),
    );
    const logEpochs = logs.map((log) => log.epochMs as number);

    const overlapStart = Math.max(
      Math.min(...harEpochs),
      Math.min(...logEpochs),
    );
    const overlapEnd = Math.min(Math.max(...harEpochs), Math.max(...logEpochs));
    const totalSpan =
      Math.max(...harEpochs, ...logEpochs) -
      Math.min(...harEpochs, ...logEpochs);

    expect(overlapEnd).toBeGreaterThan(overlapStart);
    expect((overlapEnd - overlapStart) / 1000).toBeGreaterThanOrEqual(25);
    expect(totalSpan / 1000).toBeLessThanOrEqual(40);
  });

  it("mixes ISO Z, offset, and epoch timestamps in the log stream", () => {
    expect(
      logs.some(
        (log) =>
          typeof log.timestamp === "string" && log.timestamp.endsWith("Z"),
      ),
    ).toBe(true);
    expect(
      logs.some(
        (log) =>
          typeof log.timestamp === "string" &&
          log.timestamp.includes("+05:30"),
      ),
    ).toBe(true);
    expect(logs.some((log) => typeof log.timestamp === "number")).toBe(true);
    for (const log of logs) {
      if (typeof log.timestamp === "string") {
        expect(Date.parse(log.timestamp)).toBe(log.epochMs);
      } else {
        expect(log.timestamp).toBe(log.epochMs);
      }
    }
  });
});