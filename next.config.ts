import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // sql.js must not resolve Node built-ins in the browser. Turbopack uses
    // resolveAlias for this; webpack uses the fallback below.
    resolveAlias: {
      fs: "./src/lib/emptyShim.ts",
      path: "./src/lib/emptyShim.ts",
      crypto: "./src/lib/emptyShim.ts",
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // sql.js ships a browser build that must not try to resolve Node built-ins.
  // The WASM binary itself is copied to public/sql-wasm.wasm by postinstall.
  webpack: (config) => {
    config.resolve = config.resolve ?? {};
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      crypto: false,
    };
    return config;
  },
};

export default nextConfig;