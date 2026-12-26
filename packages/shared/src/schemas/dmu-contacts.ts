import { z } from "zod";

/**
 * 采购决策人（DMU - Decision Making Unit）核心模型
 * 严格落实 PDF #1 (FJM9VELK) p.14 重点与第 4.3 节四级发现 + 四层无发信验活 + 85/55 闸门规范
 */
export const DmuRoleSchema = z.enum([
  "vp_supply_chain",
  "head_of_procurement",
  "purchasing_director",
  "category_manager",
  "global_sourcing_specialist",
  "rd_engineer",
  "qa_manager",
  "managing_director",
  "sales_generic",
  "other",
]);
export type DmuRole = z.infer<typeof DmuRoleSchema>;

export const DmuPrioritySchema = z.enum([
  "primary_decision_maker",
  "technical_evaluator",
  "influencer",
  "gatekeeper",
  "generic_inbox",
]);
export type DmuPriority = z.infer<typeof DmuPrioritySchema>;

export const DmuDiscoveryLevelSchema = z.enum([
  "L1_legal_page",
  "L2_official_registry",
  "L3_public_search",
  "L4_pattern_inferred",
  "expo_card",
  "manual",
]);
export type DmuDiscoveryLevel = z.infer<typeof DmuDiscoveryLevelSchema>;

export const EmailGateDecisionSchema = z.enum([
  "auto_send", // >= 85 (green)
  "manual_review", // 55..84 (yellow: Catch-All or inferred)
  "hard_blocked", // < 55 (red: hard blocked in code)
]);
export type EmailGateDecision = z.infer<typeof EmailGateDecisionSchema>;

export const EmailVerificationSchema = z.object({
  g1SyntaxOk: z.boolean().default(false),
  isDisposable: z.boolean().default(false),
  isRoleBased: z.boolean().default(false),
  g2MxOk: z.boolean().default(false),
  mxHosts: z.array(z.string()).default([]),
  hasSpf: z.boolean().default(false),
  hasDmarc: z.boolean().default(false),
  g3SmtpChecked: z.boolean().default(false),
  smtpDeliverable: z
    .enum(["valid", "invalid", "catch_all", "unknown", "skipped"])
    .default("skipped"),
  isCatchAll: z.boolean().default(false),
  reacherRawStatus: z.string().optional(),
  confidenceScore: z.number().min(0).max(100).default(0),
  gateDecision: EmailGateDecisionSchema.default("hard_blocked"),
  verifiedAt: z.string().datetime().optional(),
});
export type EmailVerification = z.infer<typeof EmailVerificationSchema>;

export const DmuContactSchema = z.object({
  id: z.string().min(1),
  rootDomain: z.string().min(3),
  fullName: z.string().min(1),
  title: z.string().default(""),
  department: z.string().optional(),
  normalizedRole: DmuRoleSchema.default("other"),
  dmuPriority: DmuPrioritySchema.default("influencer"),
  dmuScore: z.number().min(0).max(100).default(50),
  email: z.string().email().optional(),
  emailNormalized: z.string().optional(),
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  linkedinUrl: z.string().url().optional(),
  discoveryLevel: DmuDiscoveryLevelSchema.default("L1_legal_page"),
  verification: EmailVerificationSchema.default({}),
  evidenceRefs: z.array(z.string()).default([]),
  language: z.string().default("en"),
  timezone: z.string().default("UTC"),
  notes: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DmuContact = z.infer<typeof DmuContactSchema>;

export const DmuContactsFileSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  rootDomain: z.string().min(3),
  emailPattern: z.string().optional(),
  contacts: z.array(DmuContactSchema).default([]),
  updatedAt: z.string().datetime(),
});
export type DmuContactsFile = z.infer<typeof DmuContactsFileSchema>;
