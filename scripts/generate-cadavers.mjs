#!/usr/bin/env node
/**
 * Generates the three pre-loaded GALVANI cadavers.
 *
 * Each bundle is internally consistent:
 *   - HAR entries carry x-request-id values that also appear in server.jsonl.
 *   - Server log timestamps are the same instants as the HAR entries, but are
 *     rendered in a mix of ISO-8601 Z, ISO-8601 +05:30, and epoch-ms forms.
 *   - All events fall inside a single 25-40 second incident window.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = join(root, "public", "cadavers");

const pad = (value, width = 2) => String(value).padStart(width, "0");

/** ISO-8601 for an instant, rendered in the requested fixed offset. */
function isoWithOffset(epochMs, offsetMinutes = 0) {
  const shifted = new Date(epochMs + offsetMinutes * 60_000);
  const base = shifted.toISOString().slice(0, -1);
  if (offsetMinutes === 0) return `${base}Z`;
  const sign = offsetMinutes > 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${base}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function queryString(url) {
  const result = {};
  for (const [key, value] of new URL(url).searchParams.entries()) {
    result[key] = value;
  }
  return result;
}

function statusText(status) {
  return (
    {
      200: "OK",
      201: "Created",
      204: "No Content",
      400: "Bad Request",
      401: "Unauthorized",
      403: "Forbidden",
      404: "Not Found",
      429: "Too Many Requests",
      500: "Internal Server Error",
      502: "Bad Gateway",
      503: "Service Unavailable",
      504: "Gateway Timeout",
    }[status] ?? ""
  );
}

function timingsFor(totalMs) {
  const send = 0.2;
  const receive = Math.min(2.5, Number((totalMs * 0.05).toFixed(2)));
  const wait = Math.max(0.1, Number((totalMs - send - receive).toFixed(2)));
  return {
    blocked: 0.3,
    dns: 0.2,
    connect: 5.1,
    ssl: 2.2,
    send,
    wait,
    receive,
  };
}

function makeHarEntry({
  base,
  at,
  method,
  url,
  status,
  totalMs,
  requestId,
  origin,
  authorization,
  requestBody,
  responseBody,
  responseMimeType = "application/json",
  extraRequestHeaders = [],
  extraResponseHeaders = [],
  serverIpAddress = "203.0.113.10",
}) {
  const startedDateTime = isoWithOffset(base + Math.round(at * 1000), 0);
  const requestHeaders = [
    {
      name: "user-agent",
      value:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    },
    { name: "accept", value: "*/*" },
    { name: "accept-language", value: "en-US,en;q=0.9" },
    ...extraRequestHeaders,
  ];
  if (origin) requestHeaders.push({ name: "origin", value: origin });
  if (authorization) {
    requestHeaders.push({ name: "authorization", value: authorization });
  }
  if (requestBody) {
    requestHeaders.push({ name: "content-type", value: "application/json" });
  }
  if (requestId) {
    requestHeaders.push({ name: "x-request-id", value: requestId });
  }

  const responseHeaders = [
    { name: "content-type", value: responseMimeType },
    { name: "server", value: "envoy" },
    { name: "cache-control", value: "no-store" },
    ...extraResponseHeaders,
  ];
  if (requestId) {
    responseHeaders.push({ name: "x-request-id", value: requestId });
  }

  const entry = {
    pageref: "page_1",
    startedDateTime,
    time: totalMs,
    request: {
      method,
      url,
      httpVersion: "HTTP/2.0",
      cookies: [],
      headers: requestHeaders,
      queryString: Object.entries(queryString(url)).map(([name, value]) => ({
        name,
        value,
      })),
      headersSize: -1,
      bodySize: requestBody ? Buffer.byteLength(requestBody) : 0,
    },
    response: {
      status,
      statusText: statusText(status),
      httpVersion: "HTTP/2.0",
      cookies: [],
      headers: responseHeaders,
      content: {
        size: responseBody ? Buffer.byteLength(responseBody) : 0,
        mimeType: responseMimeType,
        ...(responseBody ? { text: responseBody } : {}),
      },
      redirectURL: "",
      headersSize: -1,
      bodySize: responseBody ? Buffer.byteLength(responseBody) : 0,
    },
    cache: {},
    timings: timingsFor(totalMs),
    serverIPAddress: serverIpAddress,
    connection: "443",
  };

  if (requestBody) {
    entry.request.postData = {
      mimeType: "application/json",
      text: requestBody,
    };
  }

  return entry;
}

function makeHar({ base, title, entries, onContentLoad, onLoad }) {
  return {
    log: {
      version: "1.2",
      creator: { name: "GALVANI Cadaver Capture", version: "1.0" },
      pages: [
        {
          startedDateTime: isoWithOffset(base, 0),
          id: "page_1",
          title,
          pageTimings: {
            onContentLoad: onContentLoad ?? 250,
            onLoad: onLoad ?? 420,
          },
        },
      ],
      entries,
    },
  };
}

function createLogCollector(base, service) {
  const records = [];
  let sequence = 0;
  return {
    add(atSeconds, level, message, fields = {}) {
      records.push({
        ms: base + Math.round(atSeconds * 1000),
        sequence: sequence++,
        level,
        message,
        fields,
      });
    },
    get count() {
      return records.length;
    },
    render() {
      records.sort((a, b) => a.ms - b.ms || a.sequence - b.sequence);
      return (
        records
          .map((record, index) => {
            // Mix: ISO Z, ISO Z, ISO Z, ISO +05:30, epoch-ms.
            const mode = index % 5;
            const timestamp =
              mode === 3
                ? isoWithOffset(record.ms, 330)
                : mode === 4
                  ? record.ms
                  : isoWithOffset(record.ms, 0);
            return JSON.stringify({
              timestamp,
              epochMs: record.ms,
              level: record.level,
              service,
              ...record.fields,
              message: record.message,
            });
          })
          .join("\n") + "\n"
      );
    },
  };
}

function writeCadaver(id, { har, logs, config }) {
  const dir = join(outRoot, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "browser.har"), JSON.stringify(har, null, 2) + "\n");
  writeFileSync(join(dir, "server.jsonl"), logs);
  writeFileSync(join(dir, "config.yaml"), config);
  return dir;
}

function base64Url(value) {
  return Buffer.from(JSON.stringify(value))
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function fakeJwt(payload) {
  return `eyJhbGciOiJIUzI1NiJ9.${base64Url(payload)}.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c_FAKE`;
}

/* ------------------------------------------------------------------ */
/* 1. black-friday-collapse                                            */
/* ------------------------------------------------------------------ */

const blackFridayBase = Date.parse("2026-11-27T13:14:50.000Z");
const blackFridayDefs = [
  { at: 0.4, method: "GET", path: "/", status: 200, total: 38 },
  { at: 0.7, method: "GET", path: "/_next/static/chunks/main-7f3a.js", status: 200, total: 12 },
  { at: 0.9, method: "GET", path: "/_next/static/css/app-91bc.css", status: 200, total: 9 },
  { at: 1.3, method: "GET", path: "/products/black-friday", status: 200, total: 85 },
  { at: 2.0, method: "GET", path: "/api/cart", status: 200, total: 44 },
  { at: 2.4, method: "GET", path: "/api/inventory?sku=GPU-RTX-5090", status: 200, total: 61 },
  { at: 3.1, method: "POST", path: "/api/checkout", status: 200, total: 310 },
  { at: 4.0, method: "GET", path: "/api/cart", status: 200, total: 48 },
  { at: 4.6, method: "GET", path: "/api/inventory?sku=CONSOLE-X", status: 200, total: 73 },
  { at: 5.2, method: "POST", path: "/api/checkout", status: 200, total: 498 },
  { at: 6.0, method: "POST", path: "/api/payment/authorize", status: 200, total: 220 },
  { at: 6.8, method: "GET", path: "/api/orders/ord_9f2c", status: 200, total: 95 },
  { at: 7.5, method: "POST", path: "/api/checkout", status: 200, total: 880 },
  { at: 8.3, method: "GET", path: "/api/inventory?sku=GPU-RTX-5090", status: 200, total: 410 },
  { at: 9.0, method: "POST", path: "/api/checkout", status: 200, total: 1240 },
  { at: 9.8, method: "POST", path: "/api/payment/authorize", status: 200, total: 1100 },
  { at: 10.6, method: "GET", path: "/api/cart", status: 200, total: 650 },
  { at: 11.4, method: "POST", path: "/api/checkout", status: 504, total: 1503 },
  { at: 12.2, method: "POST", path: "/api/checkout", status: 504, total: 1502 },
  { at: 13.0, method: "GET", path: "/api/inventory?sku=HEADPHONES-Z", status: 504, total: 1501 },
  { at: 13.8, method: "POST", path: "/api/payment/authorize", status: 504, total: 1502 },
  { at: 14.6, method: "GET", path: "/api/orders/ord_9f2c", status: 504, total: 1501 },
  { at: 15.4, method: "POST", path: "/api/checkout", status: 504, total: 1500 },
  { at: 16.2, method: "POST", path: "/api/checkout", status: 504, total: 1504 },
  { at: 17.0, method: "GET", path: "/api/cart", status: 504, total: 1501 },
  { at: 17.8, method: "GET", path: "/api/inventory?sku=GPU-RTX-5090", status: 504, total: 1502 },
  { at: 18.6, method: "POST", path: "/api/payment/authorize", status: 504, total: 1501 },
  { at: 19.4, method: "POST", path: "/api/checkout", status: 504, total: 1503 },
  { at: 20.2, method: "GET", path: "/api/orders/ord_7aa1", status: 504, total: 1502 },
  { at: 21.0, method: "POST", path: "/api/checkout", status: 504, total: 1501 },
  { at: 22.4, method: "GET", path: "/api/inventory?sku=CONSOLE-X", status: 503, total: 920 },
  { at: 24.0, method: "POST", path: "/api/checkout", status: 504, total: 1502 },
  { at: 26.0, method: "GET", path: "/api/cart", status: 504, total: 1501 },
  { at: 28.5, method: "POST", path: "/api/checkout", status: 504, total: 1503 },
  { at: 31.0, method: "GET", path: "/api/inventory?sku=GPU-RTX-5090", status: 503, total: 12 },
  { at: 34.0, method: "POST", path: "/api/checkout", status: 503, total: 8 },
];

const checkoutBody = JSON.stringify({
  cartId: "cart_8f21",
  items: [
    { sku: "GPU-RTX-5090", qty: 1 },
    { sku: "CONSOLE-X", qty: 1 },
  ],
  paymentMethod: "card",
});
const paymentBody = JSON.stringify({
  orderId: "ord_9f2c",
  amount: 1299.99,
  currency: "USD",
  capture: true,
});

const blackFridayEntries = blackFridayDefs.map((def, index) => {
  const requestId = `req-bf-${pad(index + 1, 4)}`;
  const url = `https://shop.example.com${def.path}`;
  const isApi = def.path.startsWith("/api");
  const isPost = def.method === "POST";
  const pathname = def.path.split("?")[0];
  const isScript = pathname.endsWith(".js");
  const isStyle = pathname.endsWith(".css");
  const body = def.path === "/api/checkout" ? checkoutBody : def.path === "/api/payment/authorize" ? paymentBody : undefined;
  const responseMimeType = isApi
    ? "application/json"
    : isScript
      ? "application/javascript"
      : isStyle
        ? "text/css"
        : "text/html";
  const staticBody = isScript
    ? 'self.webpackChunk_N_E.push([[7142],{9381:function(e,t,r){"use strict";r.r(t);r.d(t,{default:()=>"Black Friday"})}}]);'
    : isStyle
      ? "body{margin:0;font-family:system-ui;background:#0b0b0f;color:#f5f5f5}.checkout-button{background:#e11d48}"
      : "<!doctype html><html><head><title>Black Friday — Galvani Shop</title></head><body><main><h1>Black Friday deals</h1><div id=\"checkout-root\"></div></main></body></html>";
  const responseBody = !isApi
    ? staticBody
    : def.status === 200
      ? def.path === "/api/checkout"
        ? JSON.stringify({ orderId: "ord_9f2c", status: "confirmed", total: 1299.99 })
        : def.path === "/api/payment/authorize"
          ? JSON.stringify({ authorizationId: "auth_71ac", status: "authorized" })
          : JSON.stringify({ ok: true, path: def.path })
      : def.status === 504
        ? JSON.stringify({
            error: "upstream_timeout",
            message: "checkout-api did not respond within 1500ms",
            requestId,
          })
        : JSON.stringify({
            error: "service_unavailable",
            message: "inventory circuit breaker open",
            requestId,
          });
  return makeHarEntry({
    base: blackFridayBase,
    at: def.at,
    method: def.method,
    url,
    status: def.status,
    totalMs: def.total,
    requestId: isApi ? requestId : undefined,
    requestBody: isPost ? body : undefined,
    responseBody,
    responseMimeType,
    extraResponseHeaders:
      def.status >= 500
        ? [
            { name: "x-envoy-upstream-service-time", value: String(def.total) },
            { name: "x-error-class", value: def.status === 504 ? "UPSTREAM_TIMEOUT" : "CIRCUIT_OPEN" },
          ]
        : [],
  });
});

const blackFridayLogs = createLogCollector(blackFridayBase, "checkout-api");
blackFridayDefs.forEach((def, index) => {
  if (!def.path.startsWith("/api")) return;
  const requestId = `req-bf-${pad(index + 1, 4)}`;
  const phase = def.at < 7 ? "healthy" : def.at < 11 ? "degraded" : "collapsed";
  const common = { "x-request-id": requestId, method: def.method, path: def.path };
  blackFridayLogs.add(def.at, "info", "incoming request", {
    ...common,
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/142.0.0.0 Safari/537.36",
    traceId: `trace-bf-${pad(index + 1, 4)}`,
  });

  if (def.path === "/api/checkout") {
    if (phase === "healthy") {
      blackFridayLogs.add(def.at + 0.003, "debug", "db.pool.acquire", {
        ...common,
        poolSize: 3,
        active: 1,
        idle: 2,
        waitMs: 1,
      });
      blackFridayLogs.add(def.at + 0.007, "debug", "db.query", {
        ...common,
        query: "SELECT * FROM carts WHERE id = $1",
        durationMs: 2,
        rows: 1,
      });
      blackFridayLogs.add(def.at + 0.02, "debug", "db.query", {
        ...common,
        query: "SELECT * FROM products WHERE sku = ANY($1)",
        durationMs: 8,
        rows: 2,
      });
      blackFridayLogs.add(def.at + def.total / 1000 - 0.02, "info", "db.query", {
        ...common,
        query: "INSERT INTO orders (id, cart_id, total) VALUES ($1, $2, $3)",
        durationMs: 11,
        rows: 1,
      });
    } else if (phase === "degraded") {
      blackFridayLogs.add(def.at + 0.004, "warn", "db.pool.acquire.waiting", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        waiting: 4 + (index % 5),
        waitMs: 210 + index * 9,
      });
      blackFridayLogs.add(def.at + 0.02, "debug", "db.query", {
        ...common,
        query: "SELECT * FROM carts WHERE id = $1",
        durationMs: 84,
        rows: 1,
      });
      for (let q = 0; q < 8; q += 1) {
        blackFridayLogs.add(def.at + 0.06 + q * 0.035, "warn", "db.query.slow",
          {
            ...common,
            query: "SELECT * FROM order_items WHERE order_id = $1",
            orderId: "ord_9f2c",
            queryIndex: q + 1,
            durationMs: 45 + q * 12,
            rows: 1,
            hint: "N+1 query pattern: one SELECT per order item",
          });
      }
      blackFridayLogs.add(def.at + 0.4, "warn", "db.pool.exhausted", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        waiting: 7 + (index % 6),
        acquireTimeoutMs: 1500,
      });
    } else {
      blackFridayLogs.add(def.at + 0.002, "warn", "db.pool.acquire.waiting", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        waiting: 11 + (index % 9),
        waitMs: 0,
      });
      blackFridayLogs.add(def.at + 1.5, "error", "db.pool.timeout", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        timeoutMs: 1500,
        query: "SELECT * FROM order_items WHERE order_id = $1",
        detail: "timeout acquiring connection from pool",
      });
    }
  } else if (def.path.startsWith("/api/inventory")) {
    if (phase === "healthy") {
      blackFridayLogs.add(def.at + 0.005, "debug", "db.query", {
        ...common,
        query: "SELECT sku, stock FROM inventory WHERE sku = $1",
        durationMs: 6,
        rows: 1,
      });
    } else if (phase === "degraded") {
      blackFridayLogs.add(def.at + 0.01, "warn", "db.pool.acquire.waiting", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        waiting: 5 + (index % 4),
        waitMs: 340,
      });
      blackFridayLogs.add(def.at + 0.36, "warn", "db.query.slow", {
        ...common,
        query: "SELECT sku, stock FROM inventory WHERE sku = $1",
        durationMs: 285,
        rows: 1,
      });
    } else {
      blackFridayLogs.add(def.at + 0.002, "error", "db.pool.timeout", {
        ...common,
        poolSize: 3,
        active: 3,
        idle: 0,
        timeoutMs: 1500,
        query: "SELECT sku, stock FROM inventory WHERE sku = $1",
      });
      if (def.status === 503) {
        blackFridayLogs.add(def.at + 0.004, "error", "circuit_breaker.open", {
          ...common,
          upstream: "inventory-service",
          failureRate: 0.97,
          openForMs: 30_000,
        });
      }
    }
  } else if (def.path === "/api/payment/authorize") {
    blackFridayLogs.add(
      def.at + (phase === "collapsed" ? 1.5 : 0.02),
      phase === "collapsed" ? "error" : "warn",
      phase === "collapsed" ? "payment.gateway.timeout" : "payment.gateway.slow",
      {
        ...common,
        gateway: "stripe-compatible",
        timeoutMs: 1500,
        durationMs: phase === "collapsed" ? 1500 : 700 + index * 13,
        poolSize: 3,
        active: 3,
        idle: 0,
      },
    );
  } else {
    blackFridayLogs.add(
      def.at + (phase === "collapsed" ? 1.5 : 0.01),
      phase === "collapsed" ? "error" : "debug",
      phase === "collapsed" ? "db.pool.timeout" : "db.query",
      {
        ...common,
        query: "SELECT * FROM carts WHERE id = $1",
        durationMs: phase === "collapsed" ? 1500 : 5,
        poolSize: 3,
        active: phase === "healthy" ? 1 : 3,
        idle: phase === "healthy" ? 2 : 0,
      },
    );
  }

  blackFridayLogs.add(
    def.at + def.total / 1000,
    def.status >= 500 ? "error" : "info",
    "request completed",
    {
      ...common,
      status: def.status,
      durationMs: def.total,
      ...(def.status === 504
        ? { error: "upstream_timeout", upstream: "checkout-api", timeoutMs: 1500 }
        : def.status === 503
          ? { error: "service_unavailable", circuitBreaker: "open" }
          : {}),
    },
  );
});
blackFridayLogs.add(11.45, "error", "postgres connection rejected", {
  detail: "FATAL: sorry, too many clients already",
  database: "storefront",
  poolSize: 3,
  activeConnections: 3,
  waitingClients: 23,
});
blackFridayLogs.add(11.46, "error", "pgbouncer pool exhausted", {
  pool: "storefront-primary",
  maxClientConn: 100,
  clActive: 100,
  clWaiting: 47,
  svActive: 3,
  svIdle: 0,
});
blackFridayLogs.add(12.0, "error", "N+1 query storm detected", {
  endpoint: "/api/checkout",
  orderId: "ord_9f2c",
  queriesPerRequest: 27,
  totalQueryTimeMs: 1430,
  recommendation: "eager-load order_items with a JOIN or WHERE order_id = ANY($1)",
});

const blackFridayConfig = `# checkout-api production configuration (captured 2026-11-27)
service: checkout-api
environment: production
region: us-east-1

database:
  host: postgres-primary.internal
  port: 5432
  name: storefront
  user: checkout_app
  ssl_mode: require
  # Sized for a quiet Tuesday, not Black Friday.
  pool_size: 3
  max_overflow: 0
  pool_timeout_ms: 1500
  statement_timeout_ms: 1200

http:
  timeout_ms: 1500
  connect_timeout_ms: 250
  keep_alive: true
  max_connections: 512

checkout:
  reserve_inventory_sync: true
  payment_capture: immediate
  order_items_eager_load: false
  max_items_per_order: 25

logging:
  level: info
  include_query_timings: true
  slow_query_threshold_ms: 100
`;

const blackFridayDir = writeCadaver("black-friday-collapse", {
  har: makeHar({
    base: blackFridayBase,
    title: "Black Friday checkout cascade",
    entries: blackFridayEntries,
    onContentLoad: 312,
    onLoad: 510,
  }),
  logs: blackFridayLogs.render(),
  config: blackFridayConfig,
});

/* ------------------------------------------------------------------ */
/* 2. phantom-token-leak                                               */
/* ------------------------------------------------------------------ */

const phantomBase = Date.parse("2026-10-13T09:22:10.000Z");
const tokenAlice = fakeJwt({
  sub: "usr_482",
  email: "alice.chen@example.com",
  role: "admin",
  iat: 1793492400,
  exp: 1793496000,
});
const tokenBob = fakeJwt({
  sub: "usr_117",
  email: "bob.martinez@example.com",
  role: "viewer",
  iat: 1793492460,
  exp: 1793496300,
});
const tokenCarol = fakeJwt({
  sub: "usr_903",
  email: "carol.nguyen@example.com",
  role: "support",
  iat: 1793492520,
  exp: 1793496600,
});

const leakedDashboardUrl = `https://portal.example.com/dashboard?token=${tokenAlice}`;
const phantomDefs = [
  { at: 0.3, method: "GET", host: "portal.example.com", path: "/", status: 200, total: 42 },
  { at: 0.6, method: "GET", host: "portal.example.com", path: "/static/app-4bc2.js", status: 200, total: 18 },
  { at: 1.0, method: "GET", host: "portal.example.com", path: `/dashboard?token=${tokenAlice}`, status: 200, total: 95, token: tokenAlice },
  { at: 1.4, method: "GET", host: "api.example.com", path: `/v1/me?token=${tokenAlice}`, status: 200, total: 74, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 1.9, method: "GET", host: "api.example.com", path: `/v1/profile?token=${tokenAlice}`, status: 200, total: 63, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 2.4, method: "OPTIONS", host: "api.example.com", path: "/v1/profile", status: 204, total: 12, origin: "https://portal.example.com", preflight: true },
  { at: 2.7, method: "GET", host: "api.example.com", path: `/v1/profile?token=${tokenAlice}`, status: 403, total: 31, token: tokenAlice, auth: tokenAlice, origin: "https://evil.example.net", cors: true },
  { at: 3.2, method: "GET", host: "api.example.com", path: `/v1/billing?token=${tokenBob}`, status: 200, total: 88, token: tokenBob, auth: tokenBob, origin: "https://portal.example.com" },
  { at: 3.6, method: "POST", host: "api.example.com", path: `/v1/export?token=${tokenAlice}`, status: 200, total: 140, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 4.1, method: "GET", host: "analytics.example.net", path: `/collect?url=${encodeURIComponent(leakedDashboardUrl)}`, status: 200, total: 22, tokenInReferer: tokenAlice, referer: leakedDashboardUrl },
  { at: 4.6, method: "GET", host: "api.example.com", path: `/v1/me?token=${tokenAlice}`, status: 200, total: 69, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 5.1, method: "OPTIONS", host: "api.example.com", path: "/v1/billing", status: 403, total: 14, origin: "https://evil.example.net", preflight: true, cors: true },
  { at: 5.5, method: "GET", host: "api.example.com", path: `/v1/billing?token=${tokenBob}`, status: 403, total: 29, token: tokenBob, auth: tokenBob, origin: "https://evil.example.net", cors: true },
  { at: 6.0, method: "GET", host: "portal.example.com", path: `/dashboard?token=${tokenBob}`, status: 200, total: 81, token: tokenBob },
  { at: 6.5, method: "GET", host: "api.example.com", path: `/v1/admin/users?token=${tokenAlice}`, status: 200, total: 112, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 7.0, method: "GET", host: "api.example.com", path: `/v1/admin/users?token=${tokenAlice}`, status: 403, total: 27, token: tokenAlice, auth: tokenAlice, origin: "https://evil.example.net", cors: true },
  { at: 7.6, method: "GET", host: "cdn.example.com", path: `/pixel.gif?ref=${encodeURIComponent(`https://portal.example.com/dashboard?token=${tokenCarol}`)}`, status: 200, total: 16, tokenInReferer: tokenCarol, referer: `https://portal.example.com/dashboard?token=${tokenCarol}` },
  { at: 8.2, method: "POST", host: "api.example.com", path: `/v1/session/refresh?token=${tokenAlice}`, status: 200, total: 96, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 8.8, method: "GET", host: "api.example.com", path: `/v1/me?token=${tokenBob}`, status: 200, total: 58, token: tokenBob, auth: tokenBob, origin: "https://portal.example.com" },
  { at: 9.4, method: "OPTIONS", host: "api.example.com", path: "/v1/export", status: 403, total: 13, origin: "https://evil.example.net", preflight: true, cors: true },
  { at: 9.8, method: "GET", host: "api.example.com", path: `/v1/export?token=${tokenAlice}`, status: 403, total: 33, token: tokenAlice, auth: tokenAlice, origin: "https://evil.example.net", cors: true },
  { at: 10.5, method: "GET", host: "api.example.com", path: `/v1/profile?token=${tokenAlice}`, status: 200, total: 71, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 11.3, method: "GET", host: "api.example.com", path: `/v1/billing?token=${tokenBob}`, status: 200, total: 66, token: tokenBob, auth: tokenBob, origin: "https://portal.example.com" },
  { at: 12.2, method: "GET", host: "portal.example.com", path: `/dashboard?token=${tokenCarol}`, status: 200, total: 89, token: tokenCarol },
  { at: 14.0, method: "GET", host: "api.example.com", path: `/v1/me?token=${tokenCarol}`, status: 200, total: 61, token: tokenCarol, auth: tokenCarol, origin: "https://portal.example.com" },
  { at: 16.0, method: "GET", host: "api.example.com", path: `/v1/admin/users?token=${tokenAlice}`, status: 200, total: 121, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 20.0, method: "GET", host: "api.example.com", path: `/v1/export?token=${tokenAlice}`, status: 200, total: 154, token: tokenAlice, auth: tokenAlice, origin: "https://portal.example.com" },
  { at: 25.0, method: "GET", host: "api.example.com", path: `/v1/me?token=${tokenBob}`, status: 200, total: 57, token: tokenBob, auth: tokenBob, origin: "https://portal.example.com" },
  { at: 30.0, method: "GET", host: "api.example.com", path: `/v1/billing?token=${tokenBob}`, status: 200, total: 68, token: tokenBob, auth: tokenBob, origin: "https://portal.example.com" },
  { at: 34.0, method: "GET", host: "portal.example.com", path: `/dashboard?token=${tokenAlice}`, status: 200, total: 92, token: tokenAlice },
];

const phantomEntries = phantomDefs.map((def, index) => {
  const requestId = `req-pt-${pad(index + 1, 4)}`;
  const url = `https://${def.host}${def.path}`;
  const pathname = def.path.split("?")[0];
  const isApi = def.host === "api.example.com";
  const apiUser =
    def.token === tokenAlice
      ? "alice.chen@example.com"
      : def.token === tokenBob
        ? "bob.martinez@example.com"
        : "carol.nguyen@example.com";
  let responseBody;
  if (def.status === 204) {
    responseBody = "";
  } else if (def.status === 403) {
    responseBody = JSON.stringify({
      error: "cors_origin_denied",
      message: "Origin is not allowed to access this resource",
      requestId,
    });
  } else if (isApi) {
    responseBody = JSON.stringify({ ok: true, user: apiUser });
  } else if (def.host === "portal.example.com") {
    responseBody = pathname.endsWith(".js")
      ? 'console.log("portal boot", { build: "4bc2" });'
      : `<!doctype html><html><head><title>Portal</title></head><body><div id="app" data-token="${def.token ?? ""}"></div><script src="/static/app-4bc2.js"></script></body></html>`;
  } else if (def.host === "analytics.example.net") {
    responseBody = "ok";
  } else {
    responseBody = "GIF89a\u0001\u0000\u0001\u0000\u0080\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000!";
  }
  const responseMimeType = pathname.endsWith(".js")
    ? "application/javascript"
    : pathname.endsWith(".gif")
      ? "image/gif"
      : isApi
        ? "application/json"
        : def.host === "analytics.example.net"
          ? "text/plain"
          : "text/html";
  const corsHeaders = [
    { name: "access-control-allow-origin", value: "*" },
    { name: "access-control-allow-credentials", value: "true" },
  ];
  return makeHarEntry({
    base: phantomBase,
    at: def.at,
    method: def.method,
    url,
    status: def.status,
    totalMs: def.total,
    requestId: def.host === "api.example.com" ? requestId : undefined,
    origin: def.origin,
    authorization: def.auth ? `Bearer ${def.auth}` : undefined,
    requestBody:
      def.method === "POST"
        ? JSON.stringify({ format: "csv", includePii: true, token: def.token })
        : undefined,
    responseBody,
    responseMimeType,
    extraRequestHeaders:
      def.referer
        ? [
            { name: "referer", value: def.referer },
            { name: "x-leaked-token", value: def.tokenInReferer },
          ]
        : [],
    extraResponseHeaders: def.cors || def.preflight ? corsHeaders : [],
    serverIpAddress: def.host === "api.example.com" ? "203.0.113.24" : "203.0.113.10",
  });
});

const phantomLogs = createLogCollector(phantomBase, "identity-api");
phantomDefs.forEach((def, index) => {
  if (def.host !== "api.example.com") return;
  const requestId = `req-pt-${pad(index + 1, 4)}`;
  const email =
    def.token === tokenAlice
      ? "alice.chen@example.com"
      : def.token === tokenBob
        ? "bob.martinez@example.com"
        : "carol.nguyen@example.com";
  const userId =
    def.token === tokenAlice ? "usr_482" : def.token === tokenBob ? "usr_117" : "usr_903";
  const common = {
    "x-request-id": requestId,
    method: def.method,
    path: def.path,
    origin: def.origin ?? null,
  };
  phantomLogs.add(def.at, "info", "incoming request", {
    ...common,
    query: def.token ? { token: def.token } : {},
    authorization: def.auth ? `Bearer ${def.auth}` : null,
    tokenSource: def.token ? "query_string" : "none",
  });
  if (def.token) {
    phantomLogs.add(def.at + 0.004, "info", "auth.token.decoded", {
      ...common,
      userId,
      email,
      token: def.token,
      tokenPrefix: def.token.slice(0, 24),
      signatureValid: true,
    });
    phantomLogs.add(def.at + 0.006, "debug", "audit.login", {
      ...common,
      userId,
      email,
      token: def.token,
      sessionCookieSecure: false,
      sessionCookieSameSite: "None",
    });
  }
  if (def.preflight) {
    phantomLogs.add(
      def.at + 0.002,
      def.status === 403 ? "warn" : "info",
      "cors.preflight",
      {
        ...common,
        accessControlAllowOrigin: "*",
        accessControlAllowCredentials: true,
        requestedMethod: "GET",
        requestedHeaders: ["authorization", "content-type"],
        decision: def.status === 403 ? "rejected_by_edge" : "allowed",
      },
    );
  }
  if (def.status === 403) {
    phantomLogs.add(def.at + 0.01, "warn", "cors.origin.denied", {
      ...common,
      email,
      token: def.token,
      reason: "credentialed cross-origin read blocked",
      accessControlAllowOrigin: "*",
      accessControlAllowCredentials: true,
    });
  }
  phantomLogs.add(
    def.at + def.total / 1000,
    def.status >= 400 ? "warn" : "info",
    "request completed",
    {
      ...common,
      status: def.status,
      durationMs: def.total,
      responseBytes: def.status === 204 ? 0 : 182,
      ...(def.status === 403 ? { error: "cors_origin_denied" } : {}),
    },
  );
});
phantomLogs.add(1.95, "warn", "sensitive data written to access log", {
  field: "email",
  email: "alice.chen@example.com",
  token: tokenAlice,
  message: "user profile serialized without PII masking",
});
phantomLogs.add(3.25, "warn", "sensitive data written to access log", {
  field: "authorization",
  email: "bob.martinez@example.com",
  token: tokenBob,
  message: "bearer token logged unmasked",
});
phantomLogs.add(6.55, "error", "cors.misconfiguration", {
  accessControlAllowOrigin: "*",
  allowCredentials: true,
  detail:
    "Wildcard Access-Control-Allow-Origin cannot be used with credentialed requests; browsers will block reads but tokens remain exposed in URLs and logs.",
});
phantomLogs.add(7.05, "warn", "admin endpoint accessed with query-string token", {
  email: "alice.chen@example.com",
  token: tokenAlice,
  path: "/v1/admin/users",
  origin: "https://evil.example.net",
});

const phantomConfig = `# identity-api edge/auth configuration (captured 2026-10-13)
service: identity-api
environment: production

http:
  port: 8443
  timeout_ms: 3000

# Permissive CORS policy applied at the edge.
cors:
  Access-Control-Allow-Origin: "*"
  allow_credentials: true
  allowed_methods:
    - GET
    - POST
    - OPTIONS
  allowed_headers:
    - Authorization
    - Content-Type
    - X-Request-Id
  expose_headers:
    - X-Request-Id
  max_age: 86400

auth:
  issuer: https://identity.example.com
  token_query_param: token
  accept_token_from_query: true
  accept_authorization_header: true
  log_tokens: true
  mask_pii: false

session:
  cookie_name: galvani_session
  cookie_secure: false
  cookie_samesite: None
  cookie_http_only: false

logging:
  level: debug
  include_query_string: true
  include_authorization_header: true
  redact_fields: []
`;

const phantomDir = writeCadaver("phantom-token-leak", {
  har: makeHar({
    base: phantomBase,
    title: "Phantom token leak across portal and API",
    entries: phantomEntries,
    onContentLoad: 198,
    onLoad: 360,
  }),
  logs: phantomLogs.render(),
  config: phantomConfig,
});

/* ------------------------------------------------------------------ */
/* 3. retry-storm                                                      */
/* ------------------------------------------------------------------ */

const retryBase = Date.parse("2026-12-01T16:05:00.000Z");
const retryDefs = [];
{
  let at = 0.2;
  let index = 0;
  while (at < 34) {
    let status;
    let total;
    if (at < 4) {
      status = 200;
      total = 45 + ((index * 17) % 55);
    } else if (at < 10) {
      status = 429;
      total = 18 + ((index * 7) % 20);
    } else if (at < 20) {
      status = index % 3 === 0 ? 503 : 429;
      total = status === 503 ? 35 : 15;
    } else {
      status = 503;
      total = 8 + ((index * 5) % 20);
    }
    retryDefs.push({
      at: Number(at.toFixed(3)),
      method: "GET",
      path: `/api/inventory?sku=SKU-${1000 + (index % 12)}`,
      status,
      total,
      retryCount: index,
      clientId: "web-checkout-7f3a",
    });
    const step = at < 4 ? 0.25 : at < 10 ? 0.3 : at < 20 ? 0.5 : 1.0;
    at += step;
    index += 1;
  }
}

const retryEntries = retryDefs.map((def, index) => {
  const requestId = `req-rs-${pad(index + 1, 4)}`;
  const url = `https://shop.example.com${def.path}`;
  const responseBody =
    def.status === 200
      ? JSON.stringify({ sku: `SKU-${1000 + (index % 12)}`, available: 42 - (index % 10), reserved: index % 4 })
      : def.status === 429
        ? JSON.stringify({
            error: "rate_limited",
            message: "Too many requests. Retry after 1 second.",
            retryAfter: 1,
            requestId,
          })
        : JSON.stringify({
            error: "service_unavailable",
            message: "inventory service is overloaded",
            requestId,
          });
  return makeHarEntry({
    base: retryBase,
    at: def.at,
    method: def.method,
    url,
    status: def.status,
    totalMs: def.total,
    requestId,
    responseBody,
    extraRequestHeaders: [
      { name: "x-client-id", value: def.clientId },
      { name: "x-retry-count", value: String(def.retryCount) },
      { name: "x-retry-backoff", value: "none" },
    ],
    extraResponseHeaders:
      def.status === 429
        ? [
            { name: "retry-after", value: "1" },
            { name: "x-ratelimit-limit", value: "20" },
            { name: "x-ratelimit-remaining", value: "0" },
            { name: "x-ratelimit-reset", value: String(Math.floor(retryBase / 1000) + Math.ceil(def.at) + 1) },
          ]
        : def.status === 503
          ? [
              { name: "retry-after", value: "5" },
              { name: "x-ratelimit-remaining", value: "0" },
              { name: "x-circuit-breaker", value: "open" },
            ]
          : [
              { name: "x-ratelimit-limit", value: "20" },
              { name: "x-ratelimit-remaining", value: String(Math.max(0, 20 - (index % 20))) },
            ],
    serverIpAddress: "203.0.113.44",
  });
});

const retryLogs = createLogCollector(retryBase, "inventory-api");
retryDefs.forEach((def, index) => {
  const requestId = `req-rs-${pad(index + 1, 4)}`;
  const common = {
    "x-request-id": requestId,
    method: def.method,
    path: def.path,
    clientId: def.clientId,
    retryCount: def.retryCount,
  };
  retryLogs.add(def.at, "debug", "request received", {
    ...common,
    userAgent: "GalvaniCheckout/2.4.0 (retry-policy=none; max-retries=50)",
  });
  if (def.status === 200) {
    retryLogs.add(def.at + 0.004, "debug", "inventory.lookup", {
      ...common,
      sku: `SKU-${1000 + (index % 12)}`,
      durationMs: 6 + (index % 9),
      cacheHit: index % 4 === 0,
    });
    retryLogs.add(def.at + def.total / 1000, "info", "request completed", {
      ...common,
      status: 200,
      durationMs: def.total,
      rateLimitRemaining: Math.max(0, 20 - (index % 20)),
    });
  } else if (def.status === 429) {
    retryLogs.add(def.at + 0.002, "warn", "rate limit exceeded", {
      ...common,
      limit: 20,
      windowMs: 1000,
      burst: 10,
      remaining: 0,
      retryAfter: 1,
      action: "reject",
      detail: "client ignored Retry-After and retried immediately",
    });
    retryLogs.add(def.at + def.total / 1000, "warn", "request completed", {
      ...common,
      status: 429,
      durationMs: def.total,
      error: "rate_limited",
    });
  } else {
    retryLogs.add(def.at + 0.002, "error", "inventory service unavailable", {
      ...common,
      reason: "upstream_connect_error",
      consecutiveFailures: 5 + (index % 17),
      circuitBreaker: "open",
      workerPool: { active: 64, queued: 211, max: 64 },
    });
    retryLogs.add(def.at + def.total / 1000, "error", "request completed", {
      ...common,
      status: 503,
      durationMs: def.total,
      error: "service_unavailable",
    });
  }

  if (index > 0 && index % 10 === 0) {
    retryLogs.add(def.at + 0.001, "error", "retry storm detected", {
      clientId: def.clientId,
      requestsInWindow: 20 + index,
      windowMs: 1000,
      uniqueRequestIds: 10,
      retryPolicy: { backoff: "none", maxRetries: 50, jitter: false },
      detail: "same client issued >=10 identical requests with zero delay between retries",
    });
  }
  if (index === 30) {
    retryLogs.add(def.at + 0.003, "error", "rate limiter queue overflow", {
      queueDepth: 512,
      droppedRequests: 137,
      oldestQueuedMs: 4200,
      action: "shed_load",
    });
  }
  if (index === 50) {
    retryLogs.add(def.at + 0.003, "error", "inventory upstream collapsed", {
      upstream: "inventory-service",
      healthyHosts: 0,
      totalHosts: 6,
      lastError: "connection pool exhausted",
      retryAfterSeconds: 5,
    });
  }
});

const retryConfig = `# inventory client + edge rate-limit configuration (captured 2026-12-01)
service: inventory-api
environment: production

client:
  endpoint: /api/inventory
  timeout_ms: 2000
  # No delay between retries: the client retries as fast as the network allows.
  retry_backoff: "none"
  max_retries: 50
  retry_delay_ms: 0
  jitter: false
  respect_retry_after: false
  retry_on_status:
    - 429
    - 500
    - 502
    - 503
    - 504

polling:
  enabled: true
  interval_ms: 250
  concurrent_requests: 8
  deduplicate_inflight: false

rate_limiter:
  enabled: true
  algorithm: token_bucket
  requests_per_second: 20
  burst: 10
  action: reject
  retry_after_seconds: 1

upstream:
  connect_timeout_ms: 200
  max_connections: 64
  circuit_breaker:
    enabled: true
    failure_threshold: 10
    open_duration_ms: 30000

logging:
  level: debug
  log_rate_limit_events: true
`;

const retryDir = writeCadaver("retry-storm", {
  har: makeHar({
    base: retryBase,
    title: "Inventory retry storm: 429 avalanche into 503 collapse",
    entries: retryEntries,
    onContentLoad: 410,
    onLoad: 720,
  }),
  logs: retryLogs.render(),
  config: retryConfig,
});

/* ------------------------------------------------------------------ */
/* Manifest                                                            */
/* ------------------------------------------------------------------ */

const manifest = {
  version: 1,
  generatedAt: "2026-12-03T00:00:00.000Z",
  cadavers: [
    {
      id: "black-friday-collapse",
      name: "Black Friday Collapse",
      description:
        "A Black Friday traffic spike exhausts a three-connection Postgres pool while an N+1 order-items query storm pushes checkout past the 1500ms edge timeout. The HAR shows a clean cascade from 200s to 504s; server logs show pool waits, slow SELECTs, and 504s sharing x-request-id values.",
      severity: "critical",
      tags: ["postgres", "connection-pool", "n+1", "checkout", "504", "latency"],
      rootCause:
        "database.pool_size=3 with order_items_eager_load=false; each checkout runs 25+ serial SELECTs while holding a scarce connection, so the pool saturates and the 1500ms timeout fires.",
      window: {
        startEpochMs: blackFridayBase,
        endEpochMs: blackFridayBase + 38_000,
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
        "A fake admin JWT rides along in ?token= query parameters and Authorization headers, leaks into analytics referrers, and is printed unmasked in server logs while a wildcard CORS policy with credentials produces 403s for hostile origins.",
      severity: "high",
      tags: ["jwt", "pii", "cors", "token-leak", "credentials", "403"],
      rootCause:
        "auth.accept_token_from_query=true and logging.log_tokens=true expose bearer tokens; cors.Access-Control-Allow-Origin=\"*\" combined with allow_credentials=true is an invalid credentialed CORS policy.",
      window: {
        startEpochMs: phantomBase,
        endEpochMs: phantomBase + 36_000,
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
        "A checkout client polls /api/inventory every 250ms with retry_backoff=none and max_retries=50. It ignores Retry-After headers, turning 429 rate limiting into a self-inflicted retry storm that ends in a 503 collapse.",
      severity: "critical",
      tags: ["retry-storm", "rate-limit", "429", "503", "resilience", "backoff"],
      rootCause:
        "client.retry_backoff=\"none\" with max_retries=50 and respect_retry_after=false causes immediate retry amplification; the rate limiter sheds load until the inventory upstream circuit breaker opens.",
      window: {
        startEpochMs: retryBase,
        endEpochMs: retryBase + 35_000,
        durationSeconds: 35,
      },
      files: {
        har: "/cadavers/retry-storm/browser.har",
        logs: "/cadavers/retry-storm/server.jsonl",
        config: "/cadavers/retry-storm/config.yaml",
      },
    },
  ],
};

writeFileSync(join(outRoot, "index.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log(
  JSON.stringify(
    {
      blackFriday: {
        dir: blackFridayDir,
        harEntries: blackFridayEntries.length,
        logLines: blackFridayLogs.count,
      },
      phantomTokenLeak: {
        dir: phantomDir,
        harEntries: phantomEntries.length,
        logLines: phantomLogs.count,
      },
      retryStorm: {
        dir: retryDir,
        harEntries: retryEntries.length,
        logLines: retryLogs.count,
      },
      manifest: join(outRoot, "index.json"),
    },
    null,
    2,
  ),
);