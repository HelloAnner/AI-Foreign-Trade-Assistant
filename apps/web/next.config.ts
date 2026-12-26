import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.resolve(import.meta.dirname, "../.."),
  transpilePackages: [
    "@fta/shared",
    "@fta/core",
    "@fta/s0-playbook",
    "@fta/contact-score",
    "@fta/hunter-engine",
    "@fta/expo-engine",
    "@fta/csv-crm",
    "@fta/radar-engine",
    "@fta/outreach-engine",
  ],
  serverExternalPackages: [
    "@mariozechner/pi-agent-core",
    "@mariozechner/pi-ai",
    "pdf-parse",
    "imapflow",
    "nodemailer",
  ],
};

export default nextConfig;
