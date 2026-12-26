import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  transpilePackages: ["@fta/shared", "@fta/core"],
  serverExternalPackages: ["@mariozechner/pi-agent-core", "@mariozechner/pi-ai"],
};

export default nextConfig;
