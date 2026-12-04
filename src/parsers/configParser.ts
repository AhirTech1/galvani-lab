/**
 * GALVANI Config Parser - YAML/JSON configuration auditor.
 *
 * Zero-crash invariant: Returns { findings, warnings } and never throws
 * on malformed YAML/JSON, broken UTF-8, or missing keys.
 *
 * Also performs PII/secret redaction and records security findings.
 */

import { load } from "js-yaml";

import type { ConfigFinding, Severity } from "@/types/galvani";
import type { RedactionEvent } from "@/types/engine";

import { scrubString } from "./secretScrubber";

export interface ConfigParseResult {
  findings: ConfigFinding[];
  warnings: string[];
  redactions: RedactionEvent[];
}

/** Safe type guards */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asSeverity(value: unknown): Severity {
  const s = asString(value)?.toLowerCase();
  if (s === "info" || s === "low" || s === "medium" || s === "high" || s === "critical") {
    return s;
  }
  return "info";
}

function severityRank(severity: Severity): number {
  return { info: 0, low: 1, medium: 2, high: 3, critical: 4 }[severity];
}

function findLine(content: string, key: string): number | undefined {
  const index = content
    .split(/\r?\n/)
    .findIndex((line) => line.trim().startsWith(key));
  return index >= 0 ? index + 1 : undefined;
}

/** Parse a config file (YAML or JSON) - zero-cratch */
export function parseConfigFile(
  content: string,
  organId: string,
  organName: string,
): ConfigParseResult {
  const findings: ConfigFinding[] = [];
  const warnings: string[] = [];
  const redactions: RedactionEvent[] = [];

  // First, scan for secrets in raw lines before parsing
  // This ensures we catch secrets even if they don't match a rule
  content.split(/\r?\n/).forEach((line, index) => {
    const scrubbed = scrubString(line, organName, `line ${index + 1}`, redactions, index + 1);
    // The scrubString already recorded any PII found in the line
  });

  let config: unknown;
  try {
    config = load(content) ?? {};
  } catch (error) {
    warnings.push(`${organName}: invalid YAML/JSON - recovered gracefully`);
    return { findings, warnings, redactions };
  }

  const addFinding = (
    finding: Omit<ConfigFinding, "id" | "organFileId">,
  ): void => {
    findings.push({
      id: `cfg-${organId}-${findings.length}`,
      organFileId: organId,
      ...finding,
    });
  };

  const visit = (node: unknown, pathParts: string[], level: number = 0): void => {
    // Prevent infinite recursion
    if (level > 50) return;

    if (Array.isArray(node)) {
      node.forEach((entry, index) => visit(entry, [...pathParts, String(index)], level + 1));
      return;
    }

    const record = asRecord(node);
    if (!record) return;

    const keys = Object.keys(record);

    // Check for CORS wildcard + credentials misconfiguration
    const originKey = keys.find(
      (key) =>
        /access-control-allow-origin/i.test(key) ||
        key.toLowerCase() === "allow_origin" ||
        key.toLowerCase() === "allowed_origin",
    );
    const credentialsKey = keys.find(
      (key) =>
        key.toLowerCase() === "allow_credentials" ||
        key.toLowerCase() === "allowcredentials" ||
        /access-control-allow-credentials/i.test(key),
    );

    if (originKey && credentialsKey) {
      const originValue = record[originKey];
      const credentialsValue = record[credentialsKey];
      if (
        String(originValue).trim() === "*" &&
        (credentialsValue === true ||
          String(credentialsValue).toLowerCase() === "true")
      ) {
        addFinding({
          path: [...pathParts, originKey].join("."),
          key: originKey,
          value: "*",
          line: findLine(content, originKey),
          ruleId: "cors-wildcard-credentials",
          severity: "critical",
          title: "Wildcard CORS with credentials",
          description: `${originKey}: "*" combined with ${credentialsKey}: true lets any origin attempt credentialed reads and is rejected by browsers.`,
          recommendation:
            "Reflect only trusted origins and keep allow_credentials enabled, or disable credentials for public resources.",
        });
      }
    }

    // Check for retry policy without backoff
    const maxRetriesKey = keys.find(
      (key) => key.toLowerCase() === "max_retries",
    );
    const hasBackoff = keys.some(
      (key) => key.toLowerCase() === "retry_backoff",
    );
    if (maxRetriesKey && !hasBackoff) {
      addFinding({
        path: [...pathParts, "retry_backoff"].join("."),
        key: "retry_backoff",
        value: null,
        line: findLine(content, maxRetriesKey),
        ruleId: "retry-backoff-missing",
        severity: "medium",
        title: "Retry policy has no exponential backoff",
        description: `${maxRetriesKey} is configured but no retry_backoff is defined, so retries may fire immediately.`,
        recommendation:
          "Set retry_backoff: exponential with jitter and respect Retry-After headers.",
      });
    }

    // Check for hardcoded secrets at ANY level
    for (const [key, value] of Object.entries(record)) {
      const path = [...pathParts, key];

      if (
        /^(password|passwd|secret|api_key|apikey|access_token)$/i.test(key) &&
        typeof value === "string" &&
        (value as string).length >= 8 &&
        !/^\[REDACTED_/.test(value as string) &&
        !/^(true|false|none|null|token)$/i.test(value as string)
      ) {
        // Record redaction before adding finding
        const redactionLine = findLine(content, key);
        redactions.push({
          organName,
          kind: "SECRET",
          location: path.join("."),
          line: redactionLine,
        });

        addFinding({
          path: path.join("."),
          key,
          value: "[REDACTED_SECRET]",
          line: redactionLine,
          ruleId: "hardcoded-secret",
          severity: "high",
          title: `Hardcoded secret in ${key}`,
          description: `${path.join(".")} contains a plaintext credential that would be exposed in exports and logs.`,
          recommendation:
            "Move the secret to a managed secret store and rotate it immediately.",
        });
      }

      // Check for pool_size at ANY level
      if (/^pool_size$/i.test(key) && typeof value === "number" && (value as number) < 5) {
        const poolSizeValue = value as number;
        addFinding({
          path: path.join("."),
          key: "pool_size",
          value: poolSizeValue,
          line: findLine(content, "pool_size"),
          ruleId: "db-pool-too-small",
          severity: poolSizeValue <= 3 ? "critical" : "high",
          title: `Database connection pool is only ${poolSizeValue}`,
          description: `${path.join(".")} allows ${poolSizeValue} concurrent connection(s). A small traffic burst can exhaust the pool and stall every request.`,
          recommendation:
            "Raise pool_size to at least 20 and add pool wait/timeout alerts before the next traffic event.",
        });
      }

      // Check for retry_backoff at ANY level
      if (
        /^retry_backoff$/i.test(key) &&
        typeof value === "string" &&
        ["none", "off", "fixed", "linear", "0"].includes(value as string)
      ) {
        addFinding({
          path: path.join("."),
          key: "retry_backoff",
          value: value,
          line: findLine(content, key),
          ruleId: "retry-backoff-disabled",
          severity: "high",
          title: "Retries use zero backoff",
          description: `${path.join(".")} is "${value}", so clients retry as fast as the network allows and amplify outages.`,
          recommendation:
            "Use exponential backoff with jitter and honor Retry-After responses.",
        });
      }
    }

    // Recurse into nested objects
    for (const [key, value] of Object.entries(record)) {
      visit(value, [...pathParts, key], level + 1);
    }
  };

  visit(config, []);
  return { findings, warnings, redactions };
}
