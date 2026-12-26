import path from "node:path";
import crypto from "node:crypto";
import { normalizeRootDomain } from "@fta/shared";
import { AsyncKeyLock, appendJsonl, atomicWriteText, readJsonl } from "@fta/core";
import {
  SuppressionEntrySchema,
  type SuppressionEntry,
  type SuppressionReason,
} from "./schemas.js";

/**
 * Global Unsubscribe & Suppression Blacklist Store
 * Persisted to data/config/suppression.jsonl (PDF #3 VDGS9D6Q §4.2 & §5.2).
 * Checked synchronously before every SMTP dispatch on both exact email AND rootDomain.
 */
export class SuppressionStore {
  private readonly filePath: string;
  private readonly lock = new AsyncKeyLock();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "config", "suppression.jsonl");
  }

  async list(includeInactive = false): Promise<SuppressionEntry[]> {
    const rows = await readJsonl(this.filePath, SuppressionEntrySchema);
    const byKey = new Map<string, SuppressionEntry>();
    for (const row of rows) {
      const key = row.emailNormalized
        ? `email:${row.emailNormalized}`
        : row.rootDomain
          ? `domain:${row.rootDomain}`
          : `id:${row.id}`;
      byKey.set(key, row);
    }
    const items = Array.from(byKey.values());
    return (includeInactive ? items : items.filter((i) => i.active)).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }

  async add(input: {
    email?: string;
    rootDomain?: string;
    reason?: SuppressionReason;
    note?: string;
  }): Promise<SuppressionEntry> {
    const emailNormalized = input.email?.trim().toLowerCase();
    const rootDomain = input.rootDomain ? normalizeRootDomain(input.rootDomain) : undefined;
    if (!emailNormalized && !rootDomain) {
      throw new Error("Suppression entry requires at least an email or rootDomain.");
    }

    return this.lock.run("global:suppression", async () => {
      const entry = SuppressionEntrySchema.parse({
        id: `sup_${crypto.randomBytes(6).toString("hex")}`,
        email: emailNormalized,
        emailNormalized,
        rootDomain: rootDomain || undefined,
        reason: input.reason ?? "recipient_unsubscribed",
        note: input.note ?? "",
        active: true,
        createdAt: new Date().toISOString(),
      });
      await appendJsonl(this.filePath, entry);
      return entry;
    });
  }

  async remove(params: { email?: string; rootDomain?: string; id?: string }): Promise<boolean> {
    return this.lock.run("global:suppression", async () => {
      const rows = await readJsonl(this.filePath, SuppressionEntrySchema);
      const targetEmail = params.email?.trim().toLowerCase();
      const targetDomain = params.rootDomain ? normalizeRootDomain(params.rootDomain) : undefined;
      let removed = false;

      const kept = rows.filter((row) => {
        const hit =
          (params.id && row.id === params.id) ||
          (targetEmail && row.emailNormalized === targetEmail) ||
          (targetDomain && row.rootDomain === targetDomain && !row.emailNormalized);
        if (hit) removed = true;
        return !hit;
      });

      if (removed) {
        const serialized = kept.map((r) => JSON.stringify(r)).join("\n") + (kept.length ? "\n" : "");
        await atomicWriteText(this.filePath, serialized);
      }
      return removed;
    });
  }

  async check(email: string, rootDomain?: string): Promise<{
    suppressed: boolean;
    matchedEntry?: SuppressionEntry;
    matchType?: "email" | "domain";
  }> {
    const normEmail = email.trim().toLowerCase();
    const emailDomain = normEmail.includes("@") ? normalizeRootDomain(normEmail.split("@")[1] ?? "") : "";
    const normDomain = rootDomain ? normalizeRootDomain(rootDomain) : emailDomain;
    const active = await this.list(false);

    for (const entry of active) {
      if (entry.emailNormalized && entry.emailNormalized === normEmail) {
        return { suppressed: true, matchedEntry: entry, matchType: "email" };
      }
    }
    for (const entry of active) {
      if (
        entry.rootDomain &&
        !entry.emailNormalized &&
        (entry.rootDomain === normDomain || (emailDomain && entry.rootDomain === emailDomain))
      ) {
        return { suppressed: true, matchedEntry: entry, matchType: "domain" };
      }
    }
    return { suppressed: false };
  }
}
