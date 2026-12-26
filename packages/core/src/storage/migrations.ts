import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  CompanyAssetsManifestSchema,
  CompanyProfileSchema,
  FeedbackRulesFileSchema,
  IcpProfileSchema,
  ProviderConfigFileSchema,
  RadarWatchlistFileSchema,
} from "@fta/shared";
import { atomicWriteJson, atomicWriteText, ensureDir, pathExists, readJsonFile } from "./fs-utils.js";

export const CORE_COLLECTIONS = [
  "accounts",
  "contacts",
  "evidence",
  "expo_batches",
  "radar",
  "sequences",
  "messages",
  "icp",
  "assets",
  "tasks",
  "cache",
  "config",
] as const;

export type CoreCollectionName = (typeof CORE_COLLECTIONS)[number];

const AppliedMigrationSchema = z.object({
  id: z.string(),
  version: z.number().int().positive(),
  name: z.string(),
  collections: z.array(z.string()),
  appliedAt: z.string().datetime(),
});

export const SchemaMetaSchema = z.object({
  currentVersion: z.number().int().nonnegative(),
  collections: z.array(z.string()),
  applied: z.array(AppliedMigrationSchema),
  updatedAt: z.string().datetime(),
});
export type SchemaMeta = z.infer<typeof SchemaMetaSchema>;

export interface FileMigration {
  id: string;
  version: number;
  name: string;
  collections: CoreCollectionName[];
  up: (dataDir: string) => Promise<void>;
  down: (dataDir: string) => Promise<void>;
}

function nowIso(): string {
  return new Date().toISOString();
}

export const FILE_DB_MIGRATIONS: FileMigration[] = [
  {
    id: "0001_init_core_workspace",
    version: 1,
    name: "Initialize core workspace directories and S0 company/ICP/config/radar/tasks/expo stores",
    collections: ["icp", "assets", "config", "radar", "expo_batches", "tasks"],
    async up(dataDir) {
      const dirs = [
        "company",
        "company/assets",
        "icp",
        "config",
        "radar",
        "expo-batches",
        "tasks",
        "companies",
      ];
      for (const rel of dirs) {
        await ensureDir(path.join(dataDir, rel));
      }

      const ts = nowIso();
      const companyProfilePath = path.join(dataDir, "company", "profile.json");
      if (!(await pathExists(companyProfilePath))) {
        await atomicWriteJson(companyProfilePath, CompanyProfileSchema.parse({ updatedAt: ts }));
      }

      const assetsManifestPath = path.join(dataDir, "company", "assets", "manifest.json");
      if (!(await pathExists(assetsManifestPath))) {
        await atomicWriteJson(assetsManifestPath, CompanyAssetsManifestSchema.parse({ updatedAt: ts }));
      }

      const icpPath = path.join(dataDir, "icp", "icp.json");
      if (!(await pathExists(icpPath))) {
        await atomicWriteJson(icpPath, IcpProfileSchema.parse({ updatedAt: ts }));
      }

      const feedbackPath = path.join(dataDir, "icp", "feedback-rules.json");
      if (!(await pathExists(feedbackPath))) {
        await atomicWriteJson(feedbackPath, FeedbackRulesFileSchema.parse({ updatedAt: ts }));
      }

      const providersPath = path.join(dataDir, "config", "providers.json");
      if (!(await pathExists(providersPath))) {
        await atomicWriteJson(providersPath, ProviderConfigFileSchema.parse({ updatedAt: ts }));
      }

      const suppressionPath = path.join(dataDir, "config", "suppression.jsonl");
      if (!(await pathExists(suppressionPath))) {
        await atomicWriteText(suppressionPath, "");
      }

      const watchlistPath = path.join(dataDir, "radar", "watchlist.json");
      if (!(await pathExists(watchlistPath))) {
        await atomicWriteJson(watchlistPath, RadarWatchlistFileSchema.parse({ updatedAt: ts }));
      }
    },
    async down(dataDir) {
      const targets = [
        "company/assets/manifest.json",
        "company/profile.json",
        "icp/feedback-rules.json",
        "icp/icp.json",
        "config/providers.json",
        "config/suppression.jsonl",
        "radar/watchlist.json",
      ];
      for (const rel of targets) {
        await fs.rm(path.join(dataDir, rel), { force: true });
      }
      for (const dir of ["company/assets", "company", "icp", "config", "radar", "expo-batches", "tasks", "companies"]) {
        await fs.rm(path.join(dataDir, dir), { recursive: true, force: true });
      }
    },
  },
  {
    id: "0002_init_company_entity_contracts",
    version: 2,
    name: "Register one-company-per-folder schema contracts (accounts, DMU contacts, evidence, sequences, messages, traces)",
    collections: ["accounts", "contacts", "evidence", "sequences", "messages"],
    async up(dataDir) {
      await ensureDir(path.join(dataDir, "companies"));
      const manifestPath = path.join(dataDir, "companies", "_schema-manifest.json");
      await atomicWriteJson(manifestPath, {
        schemaVersion: 2,
        layout: "one-company-per-folder",
        domainNormalization: "tldts-root-domain",
        files: {
          accounts: "profile.json",
          contacts: "dmu-contacts.json",
          evidence: "evidence.json",
          pagesDir: "pages/",
          expoDir: "expo/",
          radarSnapshotsDir: "radar-snapshots/",
          sequences: "outreach/seq.json",
          messages: "outreach/messages.jsonl",
          agentTracesDir: "agent-traces/",
        },
        updatedAt: nowIso(),
      });
    },
    async down(dataDir) {
      await fs.rm(path.join(dataDir, "companies", "_schema-manifest.json"), { force: true });
    },
  },
  {
    id: "0003_init_three_tier_cache_and_ledger",
    version: 3,
    name: "Initialize 3-tier cache directories (search 7d, pages 14d, registry/mx 30d) and scanned-domains.jsonl ledger",
    collections: ["cache"],
    async up(dataDir) {
      for (const sub of ["cache/search", "cache/pages", "cache/registry", "cache/mx"]) {
        await ensureDir(path.join(dataDir, sub));
      }
      const ledgerPath = path.join(dataDir, "cache", "scanned-domains.jsonl");
      if (!(await pathExists(ledgerPath))) {
        await atomicWriteText(ledgerPath, "");
      }
      await atomicWriteJson(path.join(dataDir, "cache", "_policy.json"), {
        schemaVersion: 3,
        ttlDays: {
          search: 7,
          pages: 14,
          registry: 30,
          mx: 30,
          scannedDomains: 30,
        },
        updatedAt: nowIso(),
      });
    },
    async down(dataDir) {
      await fs.rm(path.join(dataDir, "cache"), { recursive: true, force: true });
    },
  },
];

export class MigrationRunner {
  private readonly metaPath: string;

  constructor(private readonly dataDir: string) {
    this.metaPath = path.join(dataDir, "_meta", "schema.json");
  }

  async getStatus(): Promise<{
    currentVersion: number;
    latestVersion: number;
    applied: SchemaMeta["applied"];
    pending: string[];
    collections: string[];
  }> {
    const meta = await this.readMeta();
    const appliedIds = new Set(meta.applied.map((m) => m.id));
    const pending = FILE_DB_MIGRATIONS.filter((m) => !appliedIds.has(m.id)).map((m) => m.id);
    const latestVersion = FILE_DB_MIGRATIONS[FILE_DB_MIGRATIONS.length - 1]?.version ?? 0;
    return {
      currentVersion: meta.currentVersion,
      latestVersion,
      applied: meta.applied,
      pending,
      collections: meta.collections,
    };
  }

  async up(): Promise<{ appliedNow: string[]; currentVersion: number; collections: string[] }> {
    await ensureDir(path.join(this.dataDir, "_meta"));
    const meta = await this.readMeta();
    const appliedIds = new Set(meta.applied.map((m) => m.id));
    const appliedNow: string[] = [];

    for (const migration of FILE_DB_MIGRATIONS) {
      if (appliedIds.has(migration.id)) continue;
      await migration.up(this.dataDir);
      meta.applied.push({
        id: migration.id,
        version: migration.version,
        name: migration.name,
        collections: [...migration.collections],
        appliedAt: nowIso(),
      });
      meta.currentVersion = migration.version;
      const collectionSet = new Set([...meta.collections, ...migration.collections]);
      meta.collections = Array.from(collectionSet);
      meta.updatedAt = nowIso();
      await atomicWriteJson(this.metaPath, meta);
      appliedNow.push(migration.id);
    }

    return {
      appliedNow,
      currentVersion: meta.currentVersion,
      collections: meta.collections,
    };
  }

  async down(steps = 1): Promise<{ rolledBack: string[]; currentVersion: number; collections: string[] }> {
    const meta = await this.readMeta();
    const rolledBack: string[] = [];
    const targetCount = Math.max(1, steps);

    for (let i = 0; i < targetCount; i++) {
      const last = meta.applied[meta.applied.length - 1];
      if (!last) break;
      const def = FILE_DB_MIGRATIONS.find((m) => m.id === last.id);
      if (!def) {
        throw new Error(`Migration definition not found for rollback: ${last.id}`);
      }
      await def.down(this.dataDir);
      meta.applied.pop();
      meta.currentVersion = meta.applied[meta.applied.length - 1]?.version ?? 0;
      const remaining = new Set<string>();
      for (const item of meta.applied) {
        for (const col of item.collections) remaining.add(col);
      }
      meta.collections = Array.from(remaining);
      meta.updatedAt = nowIso();
      await ensureDir(path.join(this.dataDir, "_meta"));
      await atomicWriteJson(this.metaPath, meta);
      rolledBack.push(last.id);
    }

    return {
      rolledBack,
      currentVersion: meta.currentVersion,
      collections: meta.collections,
    };
  }

  private async readMeta(): Promise<SchemaMeta> {
    const existing = await readJsonFile(this.metaPath, SchemaMetaSchema);
    if (existing) return existing;
    return {
      currentVersion: 0,
      collections: [],
      applied: [],
      updatedAt: nowIso(),
    };
  }
}
