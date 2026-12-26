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
      { name: "Companies", description: "One-company-per-folder 360° customer asset hub, DMU contacts, evidence & ICP feedback" },
      { name: "Imports", description: "Entry ③ Customs/Google Maps CSV & Excel dead-list smart revival pipeline" },
      { name: "Outreach", description: "S4 3-scenario Anti-AI multi-language copy engine, PDF attachment matcher, WhatsApp wa.me generator & anti-spam throttled timezone send queue" },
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
          summary: "Read 360-degree company archive (profile, sourceBatches, DMU verification summary, evidence, expo notes, radar, outreach, traces, feedback rules, timeline, files)",
          responses: { "200": { description: "Full 360-degree company workspace & archive" }, "404": { description: "Not found" } },
        },
        patch: {
          tags: ["Companies"],
          summary: "Update company profile fields, tags, status, or apply explicit manual grade override",
          responses: { "200": { description: "Updated company profile" }, "404": { description: "Not found" } },
        },
      },
      "/api/companies/{domain}/files": {
        get: {
          tags: ["Companies"],
          summary: "Browse or read native files inside data/companies/{domain}/ with path-traversal protection",
          responses: { "200": { description: "File listing or file contents" }, "404": { description: "Not found" } },
        },
      },
      "/api/companies/{domain}/notes": {
        post: {
          tags: ["Companies"],
          summary: "Add an expo booth or CRM communication note to the company workspace and timeline",
          responses: { "201": { description: "Created note" }, "404": { description: "Not found" } },
        },
      },
      "/api/companies/{domain}/feedback": {
        post: {
          tags: ["Companies"],
          summary: "Mark false_positive (误放), false_negative (误杀), or grade_override and one-click persist rule patch to ICP feedback-rules.json & icp.json",
          responses: { "201": { description: "Updated account & created ICP rule patch" }, "404": { description: "Not found" } },
        },
      },
      "/api/companies/batch": {
        post: {
          tags: ["Companies"],
          summary: "Batch add selected accounts to Radar Watchlist, add/remove tags, or update status",
          responses: { "200": { description: "Batch action summary" } },
        },
      },
      "/api/companies/export": {
        get: {
          tags: ["Companies"],
          summary: "Export filtered customer asset library accounts to clean Excel (.xlsx) or CSV",
          responses: { "200": { description: "Binary Excel or CSV download" } },
        },
        post: {
          tags: ["Companies"],
          summary: "Export selected domains or filtered customer asset library accounts to clean Excel (.xlsx) or CSV",
          responses: { "200": { description: "Binary Excel or CSV download" } },
        },
      },
      "/api/imports/preview": {
        post: {
          tags: ["Imports"],
          summary: "Upload Customs/Google Maps CSV or XLSX to auto-detect encoding, smart-map columns, and preview deduplication stats",
          responses: { "200": { description: "Import preview & suggested column mapping" } },
        },
      },
      "/api/imports": {
        get: {
          tags: ["Imports"],
          summary: "List all CSV/Excel dead-list revival import batches",
          responses: { "200": { description: "Import batch summaries" } },
        },
        post: {
          tags: ["Imports"],
          summary: "Launch async Customs/CSV dead-list revival cleaning pipeline with cache anti-collision & monotonic CRM merge",
          responses: { "201": { description: "Created import batch" } },
        },
      },
      "/api/imports/{batchId}": {
        get: {
          tags: ["Imports"],
          summary: "Inspect import batch progress, stats, revived buyers, cache hits, and eliminated reasons",
          responses: { "200": { description: "Import batch detail" }, "404": { description: "Not found" } },
        },
        delete: {
          tags: ["Imports"],
          summary: "Cancel a running import revival batch",
          responses: { "200": { description: "Cancelled batch" }, "404": { description: "Not found" } },
        },
      },
      "/api/imports/{batchId}/export": {
        get: {
          tags: ["Imports"],
          summary: "Download clean 3-sheet Excel (.xlsx) or UTF-8-BOM CSV report for a completed import batch",
          responses: { "200": { description: "Binary Excel or CSV file" }, "404": { description: "Not found" } },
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
      "/api/outreach/board": {
        get: {
          tags: ["Outreach"],
          summary: "Retrieve Page 08 outreach review board snapshot, 4-column lanes, sender quotas & PDF assets",
          responses: { "200": { description: "Outreach board snapshot" } },
        },
      },
      "/api/outreach/drafts": {
        get: {
          tags: ["Outreach"],
          summary: "List generated 3-scenario outreach drafts across companies",
          responses: { "200": { description: "Outreach drafts list" } },
        },
      },
      "/api/outreach/drafts/generate": {
        post: {
          tags: ["Outreach"],
          summary: "Generate a 1-to-1 Anti-AI audited draft (cold/expo/radar) in EN/DE/FR/ES/AR/JA with matched PDFs, LinkedIn icebreaker & WhatsApp wa.me link",
          responses: { "201": { description: "Generated outreach draft" } },
        },
      },
      "/api/outreach/drafts/{draftId}": {
        patch: {
          tags: ["Outreach"],
          summary: "Update draft copy, 1-click switch language (EN/DE/FR/ES/AR/JA), toggle PDF attachments, or record yellow-contact manual approval",
          responses: { "200": { description: "Updated outreach draft" }, "404": { description: "Draft not found" } },
        },
      },
      "/api/outreach/queue": {
        get: {
          tags: ["Outreach"],
          summary: "List throttled send queue jobs and multi-inbox daily quota / warmup status",
          responses: { "200": { description: "Queue jobs and sender quota summary" } },
        },
      },
      "/api/outreach/queue/enqueue": {
        post: {
          tags: ["Outreach"],
          summary: "Run 4-gate preflight wall (85/55 gate, suppression, MX+sequence, <=10MB PDF) and enqueue drafts into timezone-throttled queue",
          responses: { "201": { description: "Enqueued jobs" }, "422": { description: "Preflight rejected" } },
        },
      },
      "/api/outreach/queue/process": {
        post: {
          tags: ["Outreach"],
          summary: "Process due send-queue jobs with multi-inbox round-robin, random jitter & redacted SMTP diagnostics",
          responses: { "200": { description: "Dispatch batch report" } },
        },
      },
      "/api/outreach/queue/{jobId}": {
        delete: {
          tags: ["Outreach"],
          summary: "Cancel a queued send job",
          responses: { "200": { description: "Cancelled job" }, "404": { description: "Job not found" } },
        },
      },
      "/api/outreach/suppression": {
        get: {
          tags: ["Outreach"],
          summary: "List global unsubscribe & bounce suppression blacklist entries",
          responses: { "200": { description: "Suppression list" } },
        },
        post: {
          tags: ["Outreach"],
          summary: "Add an email or rootDomain to data/config/suppression.jsonl",
          responses: { "201": { description: "Added suppression entry" } },
        },
        delete: {
          tags: ["Outreach"],
          summary: "Remove an entry from suppression blacklist",
          responses: { "200": { description: "Removal status" } },
        },
      },
      "/api/outreach/whatsapp": {
        post: {
          tags: ["Outreach"],
          summary: "Generate a <=260 char conversational WhatsApp script in EN/DE/FR/ES/AR/JA and canonical wa.me deep link",
          responses: { "200": { description: "WhatsApp script & wa.me link" } },
        },
      },
    },
  } as const;
}
