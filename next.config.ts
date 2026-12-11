import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
  experimental: {
    proxyClientMaxBodySize: "2gb",
  },
  turbopack: {
    root: rootDir,
  },
};

export default nextConfig;
