/**
 * UI-facing engine adapter.
 *
 * The UI imports only from this module. When the real engine lands, change the
 * single marked import below to "@/engine" and set USE_LIVE_ENGINE = true.
 */
import type {
  AutopsySession,
  GeneratePostmortemMarkdown,
  IngestOrgans,
  RunReadOnlySql,
  SqlQueryResult,
} from "@/types/engine";
import type {
  CadaverBundle,
  CadaverManifest,
  OrganFile,
  OrganFileFormat,
  OrganFileType,
} from "@/types/galvani";
import {
  ingestOrgans as liveIngestOrgans,
  runReadOnlySql as liveRunReadOnlySql,
  generatePostmortemMarkdown as liveGeneratePostmortemMarkdown,
} from "@/engine";

/**
 * Built-in specimen index. The header renders these immediately (including
 * during SSR), then `fetchCadaverManifest` hydrates/overrides them from
 * /cadavers/index.json. This keeps the three cadavers one click away even if
 * the manifest request is slow or fails.
 */
export const CADAVER_CATALOG: CadaverBundle[] = [
  {
    id: "black-friday-collapse",
    name: "Black Friday Collapse",
    description:
      "Checkout cascade: a three-connection Postgres pool and N+1 order-item queries collapse into 504s.",
    severity: "critical",
    tags: ["postgres", "connection-pool", "n+1", "checkout", "504", "latency"],
    rootCause:
      "database.pool_size=3 with order_items_eager_load=false; serial order_items SELECTs hold scarce connections until the 1500ms timeout fires.",
    window: {
      startEpochMs: 1795785290000,
      endEpochMs: 1795785328000,
      durationSeconds: 38,
    },
    files: {
      har: "/cadavers/black-friday-collapse/browser.har",
      logs: "/cadavers/black-friday-collapse/server.jsonl",
      config: "/cadavers/black-friday-collapse/config.yaml",
    },
  },
  {
    id: "phantom-token-leak",
    name: "Phantom Token Leak",
    description:
      "Fake JWTs leak through query strings, Authorization headers, referrers, and unmasked logs while wildcard CORS produces 403s.",
    severity: "high",
    tags: ["jwt", "pii", "cors", "token-leak", "credentials", "403"],
    rootCause:
      "auth.accept_token_from_query=true and logging.log_tokens=true expose bearer tokens; wildcard CORS with credentials is invalid.",
    window: {
      startEpochMs: 1791883330000,
      endEpochMs: 1791883366000,
      durationSeconds: 36,
    },
    files: {
      har: "/cadavers/phantom-token-leak/browser.har",
      logs: "/cadavers/phantom-token-leak/server.jsonl",
      config: "/cadavers/phantom-token-leak/config.yaml",
    },
  },
  {
    id: "retry-storm",
    name: "Retry Storm",
    description:
      "A zero-backoff poller hammers /api/inventory, turning 429 rate limiting into a 503 collapse.",
    severity: "critical",
    tags: ["retry-storm", "rate-limit", "429", "503", "resilience", "backoff"],
    rootCause:
      "client.retry_backoff=\"none\" with max_retries=50 and respect_retry_after=false amplifies every 429/503.",
    window: {
      startEpochMs: 1796141100000,
      endEpochMs: 1796141135000,
      durationSeconds: 35,
    },
    files: {
      har: "/cadavers/retry-storm/browser.har",
      logs: "/cadavers/retry-storm/server.jsonl",
      config: "/cadavers/retry-storm/config.yaml",
    },
  },
];

export const CADAVER_SYMPTOM_TAGS: Record<string, string> = {
  "black-friday-collapse": "504 CASCADE",
  "phantom-token-leak": "JWT/CORS LEAK",
  "retry-storm": "429 RETRY STORM",
};

export function symptomTagFor(bundle: CadaverBundle): string {
  return (
    CADAVER_SYMPTOM_TAGS[bundle.id] ??
    bundle.tags[0]?.toUpperCase() ??
    "ANOMALY"
  );
}

export function createFallbackManifest(): CadaverManifest {
  return {
    version: 1,
    generatedAt: "2026-12-03T00:00:00.000Z",
    cadavers: CADAVER_CATALOG,
  };
}

export const USE_LIVE_ENGINE = true;
export const ENGINE_MODE = USE_LIVE_ENGINE ? "live" : "mock";

const engine: {
  ingestOrgans: IngestOrgans;
  runReadOnlySql: RunReadOnlySql;
  generatePostmortemMarkdown: GeneratePostmortemMarkdown;
} = {
  ingestOrgans: liveIngestOrgans,
  runReadOnlySql: liveRunReadOnlySql,
  generatePostmortemMarkdown: liveGeneratePostmortemMarkdown,
};

export const ingestOrgans: IngestOrgans = (organs, options) =>
  engine.ingestOrgans(organs, options);

export const runReadOnlySql: RunReadOnlySql = (
  session: AutopsySession,
  sql: string,
): Promise<SqlQueryResult> => engine.runReadOnlySql(session, sql);

export const generatePostmortemMarkdown: GeneratePostmortemMarkdown = (
  session: AutopsySession,
): string => engine.generatePostmortemMarkdown(session);

async function fetchText(path: string): Promise<string> {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(
      `Failed to load ${path} (${response.status} ${response.statusText})`,
    );
  }
  return response.text();
}

function byteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

function makeOrgan(
  bundle: CadaverBundle,
  type: OrganFileType,
  format: OrganFileFormat,
  name: string,
  content: string,
): OrganFile {
  return {
    id: `${bundle.id}-${type}`,
    name,
    type,
    format,
    sizeBytes: byteLength(content),
    content,
    addedAt: new Date().toISOString(),
    source: "cadaver",
    cadaverId: bundle.id,
  };
}

/**
 * Load public/cadavers/index.json and merge it over the built-in catalog.
 * The merge guarantees all three canonical specimens are present and keeps
 * the header deterministic even if the JSON is reordered or partially edited.
 */
export async function fetchCadaverManifest(): Promise<CadaverManifest> {
  const response = await fetch("/cadavers/index.json", { cache: "no-store" });
  if (!response.ok) {
    throw new Error(
      `Failed to load cadaver manifest (${response.status} ${response.statusText})`,
    );
  }

  const payload = (await response.json()) as Partial<CadaverManifest>;
  if (!payload || !Array.isArray(payload.cadavers)) {
    throw new Error("Cadaver manifest is malformed: missing cadavers array");
  }

  const merged = new Map<string, CadaverBundle>(
    CADAVER_CATALOG.map((bundle) => [bundle.id, bundle]),
  );

  for (const entry of payload.cadavers) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      typeof entry.name !== "string" ||
      !entry.files ||
      typeof entry.files.har !== "string" ||
      typeof entry.files.logs !== "string" ||
      typeof entry.files.config !== "string"
    ) {
      throw new Error("Cadaver manifest contains an invalid specimen entry");
    }
    const fallback = merged.get(entry.id);
    merged.set(entry.id, { ...fallback, ...entry });
  }

  const cadavers = CADAVER_CATALOG.map(
    (bundle) => merged.get(bundle.id) ?? bundle,
  );
  for (const entry of payload.cadavers) {
    if (!CADAVER_CATALOG.some((bundle) => bundle.id === entry.id)) {
      cadavers.push(entry);
    }
  }

  return {
    version: payload.version ?? 1,
    generatedAt: payload.generatedAt ?? new Date().toISOString(),
    cadavers,
  };
}

/** Fetch all three organs for a pre-loaded cadaver in parallel. */
export async function loadCadaverOrgans(
  bundle: CadaverBundle,
): Promise<OrganFile[]> {
  const [harContent, logContent, configContent] = await Promise.all([
    fetchText(bundle.files.har),
    fetchText(bundle.files.logs),
    fetchText(bundle.files.config),
  ]);

  return [
    makeOrgan(bundle, "har", "har", "browser.har", harContent),
    makeOrgan(
      bundle,
      "log",
      bundle.files.logs.endsWith(".jsonl") ? "jsonl" : "unknown",
      "server.jsonl",
      logContent,
    ),
    makeOrgan(
      bundle,
      "config",
      bundle.files.config.endsWith(".json") ? "json" : "yaml",
      "config.yaml",
      configContent,
    ),
  ];
}

/** Convenience: fetch + ingest a pre-loaded cadaver in one call. */
export async function loadCadaverSession(
  bundle: CadaverBundle,
): Promise<AutopsySession> {
  const organs = await loadCadaverOrgans(bundle);
  return ingestOrgans(organs, { sessionId: `cadaver-${bundle.id}` });
}

function formatForUpload(file: File, type: OrganFileType): OrganFileFormat {
  const name = file.name.toLowerCase();
  if (type === "har") return "har";
  if (type === "log") return name.endsWith(".jsonl") ? "jsonl" : "nginx";
  if (name.endsWith(".json")) return "json";
  return "yaml";
}

/** Read a user-dropped file into an OrganFile without any network access. */
export async function organFromUpload(
  file: File,
  type: OrganFileType,
): Promise<OrganFile> {
  const content = await file.text();
  return {
    id: `upload-${type}-${file.lastModified}-${file.name}`,
    name: file.name,
    type,
    format: formatForUpload(file, type),
    sizeBytes: file.size,
    content,
    addedAt: new Date().toISOString(),
    source: "upload",
  };
}