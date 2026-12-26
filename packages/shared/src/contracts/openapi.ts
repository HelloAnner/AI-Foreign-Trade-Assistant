/**
 * OpenAPI 3.1.0 Contract Document for Parallel P1/P2/P3/P4 Consumption
 * Served live at GET /api/openapi
 */
export function buildOpenApiSpec() {
  return {
    openapi: "3.1.0",
    info: {
      title: "AI Foreign Trade Assistant API",
      version: "1.0.0",
      description:
        "Pure TypeScript + Pi Agent + Local data/ File Workspace DB API Contract (PDF #1 Gate-0 Baseline).",
    },
    servers: [{ url: "http://localhost:3000", description: "Local Next.js Dev Server" }],
    tags: [
      { name: "System", description: "Health, migrations, and OpenAPI contract" },
      { name: "Auth", description: "Admin HttpOnly JWT auth and Booth QR scoped tokens" },
      { name: "Providers", description: "Page 10 multi-provider routing & AES-256-GCM masked secrets" },
      { name: "Companies", description: "One-company-per-folder workspace, DMU contacts & evidence" },
      { name: "Tasks & SSE", description: "Async task queue and SSE event bus with Last-Event-ID replay" },
      { name: "Cache", description: "3-tier cache & scanned-domains.jsonl cost-saving metrics" },
    ],
    paths: {
      "/api/health": {
        get: {
          tags: ["System"],
          summary: "Check runtime, file-DB schema version, memory index, and queue health",
          responses: { "200": { description: "Healthy status payload" } },
        },
      },
      "/api/openapi": {
        get: {
          tags: ["System"],
          summary: "Retrieve live OpenAPI 3.1 contract document",
          responses: { "200": { description: "OpenAPI 3.1 JSON" } },
        },
      },
      "/api/auth/login": {
        post: {
          tags: ["Auth"],
          summary: "Authenticate admin and set HttpOnly JWT cookie",
          responses: { "200": { description: "Authenticated session" }, "401": { description: "Invalid credentials" } },
        },
      },
      "/api/auth/logout": {
        post: {
          tags: ["Auth"],
          summary: "Clear HttpOnly JWT session cookie",
          responses: { "200": { description: "Logged out" } },
        },
      },
      "/api/auth/me": {
        get: {
          tags: ["Auth"],
          summary: "Return current authenticated user session",
          responses: { "200": { description: "Session details" }, "401": { description: "Unauthenticated" } },
        },
      },
      "/api/auth/booth-token": {
        get: {
          tags: ["Auth"],
          summary: "List active and revoked Booth QR H5 tokens",
          responses: { "200": { description: "Booth token inventory" } },
        },
        post: {
          tags: ["Auth"],
          summary: "Issue short-lived signed Booth QR H5 token for WeChat scan",
          responses: { "201": { description: "Signed Booth token" } },
        },
        delete: {
          tags: ["Auth"],
          summary: "Revoke a Booth QR token by jti",
          responses: { "200": { description: "Token revoked" } },
        },
      },
      "/api/providers": {
        get: {
          tags: ["Providers"],
          summary: "Get Page 10 provider configuration with strictly masked credentials",
          responses: { "200": { description: "Masked provider configuration" } },
        },
        put: {
          tags: ["Providers"],
          summary: "Update provider routing config and/or encrypt new secrets with AES-256-GCM",
          responses: { "200": { description: "Updated masked provider configuration" } },
        },
      },
      "/api/providers/test": {
        post: {
          tags: ["Providers"],
          summary: "Run live or dry-run connectivity health check on a configured provider slot",
          responses: { "200": { description: "Health check diagnostic result" } },
        },
      },
      "/api/companies": {
        get: {
          tags: ["Companies"],
          summary: "Query accounts via in-memory index with country/grade/channel/source distribution stats",
          responses: { "200": { description: "Filtered accounts and distribution aggregates" } },
        },
        post: {
          tags: ["Companies"],
          summary: "Upsert a company workspace (enforcing monotonic grade merge & atomic writes)",
          responses: { "201": { description: "Created or upgraded company profile" } },
        },
      },
      "/api/companies/{domain}": {
        get: {
          tags: ["Companies"],
          summary: "Read 360-degree company workspace (profile, DMU contacts, evidence, outreach, traces, files)",
          responses: { "200": { description: "Full company workspace bundle" }, "404": { description: "Not found" } },
        },
      },
      "/api/tasks": {
        get: {
          tags: ["Tasks & SSE"],
          summary: "List queued, running, and completed async tasks",
          responses: { "200": { description: "Task list" } },
        },
        post: {
          tags: ["Tasks & SSE"],
          summary: "Enqueue a new async task (persisted to data/tasks/)",
          responses: { "201": { description: "Enqueued task record" } },
        },
      },
      "/api/tasks/{id}": {
        get: {
          tags: ["Tasks & SSE"],
          summary: "Get task detail and usage metrics",
          responses: { "200": { description: "Task record" }, "404": { description: "Not found" } },
        },
        delete: {
          tags: ["Tasks & SSE"],
          summary: "Cancel a queued or running task",
          responses: { "200": { description: "Cancelled task record" } },
        },
      },
      "/api/events": {
        get: {
          tags: ["Tasks & SSE"],
          summary: "Subscribe to real-time SSE stream with Last-Event-ID replay & topic/taskId filtering",
          parameters: [
            { name: "topic", in: "query", schema: { type: "string" } },
            { name: "taskId", in: "query", schema: { type: "string" } },
            { name: "lastEventId", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "text/event-stream" } },
        },
      },
      "/api/cache/stats": {
        get: {
          tags: ["Cache"],
          summary: "Inspect 3-tier cache counts, scanned-domains dedup ledger, and estimated cost saved",
          responses: { "200": { description: "Cache metrics" } },
        },
      },
    },
  } as const;
}
