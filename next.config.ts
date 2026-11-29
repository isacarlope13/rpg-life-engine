import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  distDir: process.env.OAKHAVEN_QA_RUNTIME === "1" ? ".next-qa" : ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  // ESLint se ejecuta en paso dedicado de CI (ci-quality.yml) para separar deuda histórica de regresiones sin desactivar reglas.
  eslint: { ignoreDuringBuilds: true },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          ...(process.env.OAKHAVEN_QA_RUNTIME === "1" ? [
            { key: "X-OakHaven-QA", value: "tklsdqfuzbyyaxqezlab" },
            { key: "Content-Security-Policy", value: "connect-src 'self' ws://127.0.0.1:3100 https://tklsdqfuzbyyaxqezlab.supabase.co" },
          ] : []),
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "X-DNS-Prefetch-Control",
            value: "on",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
