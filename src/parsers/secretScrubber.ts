/**
 * GALVANI Parsers - Secret Scrubber Module
 * Mandatory PII and secret redaction before storage or export.
 *
 * Security invariant: All JWTs, Bearer tokens, query secrets, and emails
 * must be redacted with deterministic tags and recorded as security findings.
 */

import type { RedactionEvent } from "@/types/engine";

// PII/Secret patterns - these must cover all cases from the invariants
export const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
export const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
export const SECRET_PARAM_PATTERN = /([?&](?:token|access_token|api_key|apikey|secret|password)=)([^&#\s"']+)/gi;
export const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export type SecretKind = "JWT" | "BEARER" | "SECRET" | "EMAIL";

/** Record a redaction event with location metadata */
function recordRedaction(
  events: RedactionEvent[],
  organName: string,
  kind: SecretKind,
  location: string,
  line?: number,
): void {
  events.push({
    organName,
    kind,
    location,
    ...(line !== undefined ? { line } : {}),
  });
}

/**
 * Scrub a string value and record redaction events.
 * Returns the scrubbed string with deterministic tags.
 */
export function scrubString(
  value: string,
  organName: string,
  location: string,
  events: RedactionEvent[],
  line?: number,
): string {
  let result = value;

  // Order matters: check forBearer first to avoid partial matches
  result = result.replace(BEARER_PATTERN, () => {
    recordRedaction(events, organName, "BEARER", location, line);
    return "[REDACTED_BEARER]";
  });

  result = result.replace(JWT_PATTERN, () => {
    recordRedaction(events, organName, "JWT", location, line);
    return "[REDACTED_JWT]";
  });

  result = result.replace(SECRET_PARAM_PATTERN, (_match, prefix: string) => {
    recordRedaction(events, organName, "SECRET", location, line);
    return `${prefix}[REDACTED_SECRET]`;
  });

  result = result.replace(EMAIL_PATTERN, () => {
    recordRedaction(events, organName, "EMAIL", location, line);
    return "[REDACTED_EMAIL]";
  });

  return result;
}

/**
 * Recursively scrub all string values in a structure while tracking redactions.
 * Used for scrubbing JSON payloads, headers, and config objects.
 */
export function scrubValue(
  value: unknown,
  organName: string,
  location: string,
  events: RedactionEvent[],
  line?: number,
): unknown {
  if (typeof value === "string") {
    return scrubString(value, organName, location, events, line);
  }

  if (Array.isArray(value)) {
    return value.map((item, index) =>
      scrubValue(item, organName, `${location}[${index}]`, events, line),
    );
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = scrubValue(
        entry,
        organName,
        `${location}.${key}`,
        events,
        line,
      );
    }
    return result;
  }

  return value;
}

/**
 * Create a redaction event template for config findings.
 * Used when secrets are found in configuration files.
 */
export function createSecretFinding(
  organName: string,
  path: string,
  key: string,
  line?: number,
): RedactionEvent {
  const events: RedactionEvent[] = [];
  // Record the secret location before masking
  recordRedaction(events, organName, "SECRET", path, line);
  return events[0]!;
}
