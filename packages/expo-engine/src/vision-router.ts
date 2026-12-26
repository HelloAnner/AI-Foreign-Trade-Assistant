import { z } from "zod";
import type { ImageContent, Model } from "@mariozechner/pi-ai";
import type { LlmProviderSlot } from "@fta/shared";
import {
  runPiAgentWithContract,
  type FileWorkspaceDb,
  type ProviderService,
  type SseEventBus,
} from "@fta/core";
import type {
  RawMultimodalCardPayload,
  ResolvedVisionSlot,
  VisionCardExtractorHook,
} from "./types.js";

/**
 * Explicit error raised when Page 10 routes A4 to text-only slots or no multimodal vision slot is available.
 * Per Gate-2 (VDGS9D6Q v2 §2.1), the system MUST instruct the user to switch to a vision-capable model
 * and MUST NEVER fall back to a standalone OCR engine (Tesseract/PaddleOCR/ocr_card).
 */
export class VisionSlotGuardrailError extends Error {
  readonly code = "VISION_SLOT_REQUIRED";
  readonly rejectedSlots: Array<{ slotId: string; model: string; reason: string }>;

  constructor(
    message: string,
    rejectedSlots: Array<{ slotId: string; model: string; reason: string }> = [],
  ) {
    super(message);
    this.name = "VisionSlotGuardrailError";
    this.rejectedSlots = rejectedSlots;
  }
}

const TEXT_ONLY_MODEL_PATTERNS = [
  /^deepseek-(chat|reasoner|coder|r1|v3)/i,
  /^o1-mini$/i,
  /^o3-mini$/i,
  /^gpt-3\.5/i,
  /^text-embedding/i,
  /^bge-/i,
  /^qwen(?:\d(?:\.\d)?)?-(?:turbo|plus|max|coder|math|long)$/i,
  /^mistral-(?:7b|nemo|codestral)/i,
  /^llama-?3(?:\.1|\.3)?-\d+b(?!.*vision)/i,
];

const VISION_CAPABLE_MODEL_PATTERNS = [
  /gpt-4o/i,
  /gpt-4\.1/i,
  /gpt-4\.5/i,
  /gpt-5/i,
  /gpt-4-vision/i,
  /gpt-4-turbo/i,
  /^o1(?:-20\d\d)?$/i,
  /^o3(?:-20\d\d)?$/i,
  /^o4-mini/i,
  /claude-3/i,
  /claude-4/i,
  /claude-(?:sonnet|opus|haiku)-4/i,
  /gemini-(?:1\.5|2\.0|2\.5|3|pro-vision|flash|pro)/i,
  /qwen.*vl/i,
  /glm-4v/i,
  /pixtral/i,
  /llava/i,
  /internvl/i,
  /vision/i,
  /vl-/i,
  /-vl$/i,
  /multimodal/i,
  /doubao-.*vision/i,
  /kimi-k2\.5/i,
  /moonshot-v1-.*vision/i,
];

/**
 * Classifies whether a Page 10 LLM slot supports native multimodal ImageContent input.
 */
export function isVisionCapableModel(provider: string, modelName: string): boolean {
  const m = modelName.trim();
  if (!m) return false;
  const bare = m.includes("/") ? (m.split("/").pop() ?? m) : m;

  for (const pat of TEXT_ONLY_MODEL_PATTERNS) {
    if (pat.test(bare) || pat.test(m)) return false;
  }
  for (const pat of VISION_CAPABLE_MODEL_PATTERNS) {
    if (pat.test(bare) || pat.test(m)) return true;
  }
  // Provider-level defaults: Google Gemini and Anthropic Claude 3+ are multimodal by default
  if (provider === "google" && /gemini/i.test(bare)) return true;
  if (provider === "anthropic" && /claude/i.test(bare)) return true;
  return false;
}

function defaultBaseUrlForSlot(kind: LlmProviderSlot["kind"]): string {
  switch (kind) {
    case "openai":
      return "https://api.openai.com/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "deepseek":
      return "https://api.deepseek.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    default:
      return "https://api.openai.com/v1";
  }
}

function inferApiStyle(kind: LlmProviderSlot["kind"]): ResolvedVisionSlot["apiStyle"] {
  if (kind === "anthropic") return "anthropic";
  return "openai-completions";
}

/**
 * Resolves the ordered failover chain of vision-capable LLM slots from Page 10 ProviderService
 * (prioritizing boothLiveSlotId -> deepReasoningSlotId -> remaining enabled vision slots -> env fallbacks).
 * Enforces the Gate-2 Vision Slot Routing Guardrail: rejects text-only slots explicitly.
 */
export async function resolveVisionLlmChain(
  providers: ProviderService,
): Promise<{
  slots: ResolvedVisionSlot[];
  rejectedSlots: Array<{ slotId: string; model: string; reason: string }>;
}> {
  const seenIds = new Set<string>();
  const orderedCandidates: LlmProviderSlot[] = [];

  for (const role of ["boothLiveSlotId", "deepReasoningSlotId"] as const) {
    try {
      const chain = await providers.resolveLlmChain(role);
      for (const slot of chain) {
        if (!seenIds.has(slot.id)) {
          seenIds.add(slot.id);
          orderedCandidates.push(slot);
        }
      }
    } catch {
      // ignore and continue
    }
  }

  const visionSlots: ResolvedVisionSlot[] = [];
  const rejectedSlots: Array<{ slotId: string; model: string; reason: string }> = [];

  for (const slot of orderedCandidates) {
    if (!isVisionCapableModel(slot.kind, slot.defaultModel)) {
      rejectedSlots.push({
        slotId: slot.id,
        model: slot.defaultModel,
        reason: `纯文本模型不支持 ImageContent 多模态直识`,
      });
      continue;
    }
    const apiKey = await providers.vault.getSecret(slot.secretRef);
    if (!apiKey || !apiKey.trim()) {
      rejectedSlots.push({
        slotId: slot.id,
        model: slot.defaultModel,
        reason: `密钥库缺少 secretRef="${slot.secretRef}"`,
      });
      continue;
    }
    visionSlots.push({
      slotId: slot.id,
      provider: slot.kind,
      model: slot.defaultModel,
      baseUrl: (slot.baseUrl ?? defaultBaseUrlForSlot(slot.kind)).replace(/\/+$/, ""),
      apiKey: apiKey.trim(),
      apiStyle: inferApiStyle(slot.kind),
    });
  }

  // Env fallbacks ONLY when Page 10 did not explicitly configure a text-only routing override
  // (or when no slots are configured at all in Page 10)
  if (visionSlots.length === 0 && orderedCandidates.length === 0) {
    if (process.env.OPENAI_API_KEY) {
      visionSlots.push({
        slotId: "env-openai-vision",
        provider: "openai",
        model: process.env.OPENAI_VISION_MODEL || process.env.OPENAI_MODEL || "gpt-4o",
        baseUrl: (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
        apiKey: process.env.OPENAI_API_KEY.trim(),
        apiStyle: "openai-completions",
      });
    }
    if (process.env.ANTHROPIC_API_KEY) {
      visionSlots.push({
        slotId: "env-anthropic-vision",
        provider: "anthropic",
        model: process.env.ANTHROPIC_MODEL || "claude-3-5-sonnet-latest",
        baseUrl: (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, ""),
        apiKey: process.env.ANTHROPIC_API_KEY.trim(),
        apiStyle: "anthropic",
      });
    }
    if (process.env.GEMINI_API_KEY) {
      const primaryGemini = process.env.GEMINI_VISION_MODEL || "gemini-3.1-flash-lite";
      visionSlots.push({
        slotId: "env-gemini-vision",
        provider: "google",
        model: primaryGemini,
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: process.env.GEMINI_API_KEY.trim(),
        apiStyle: "openai-completions",
      });
      if (primaryGemini !== "gemini-3-flash-preview") {
        visionSlots.push({
          slotId: "env-gemini-vision-backup",
          provider: "google",
          model: "gemini-3-flash-preview",
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          apiKey: process.env.GEMINI_API_KEY.trim(),
          apiStyle: "openai-completions",
        });
      }
    }
    if (process.env.OPENROUTER_API_KEY) {
      const orModel = process.env.OPENROUTER_VISION_MODEL || "openai/gpt-4o";
      if (isVisionCapableModel("openrouter", orModel)) {
        visionSlots.push({
          slotId: "env-openrouter-vision",
          provider: "openrouter",
          model: orModel,
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: process.env.OPENROUTER_API_KEY.trim(),
          apiStyle: "openai-completions",
        });
      }
    }
  }

  return { slots: visionSlots, rejectedSlots };
}

const RawLlmCardOutputSchema = z.object({
  fullName: z.string().default(""),
  title: z.string().default(""),
  company: z.string().default(""),
  email: z.string().optional(),
  phone: z.string().optional(),
  whatsapp: z.string().optional(),
  website: z.string().optional(),
  countryCode: z.string().default("UN"),
  language: z.string().default("en"),
  address: z.string().optional(),
  boothNo: z.string().optional(),
  boothNotes: z.string().optional(),
  confidence: z
    .object({
      fullName: z.number().min(0).max(100).default(85),
      title: z.number().min(0).max(100).default(80),
      company: z.number().min(0).max(100).default(85),
      email: z.number().min(0).max(100).default(80),
      phoneOrWhatsapp: z.number().min(0).max(100).default(80),
      website: z.number().min(0).max(100).default(80),
    })
    .default({}),
  warnings: z.array(z.string()).default([]),
});

function buildPiModelForVisionSlot(slot: ResolvedVisionSlot): Model<any> {
  const api = slot.apiStyle === "anthropic" ? "anthropic-messages" : "openai-completions";
  const isStrictOpenAi = slot.provider === "openai" && slot.baseUrl.includes("api.openai.com");
  return {
    id: slot.model,
    name: `${slot.provider}/${slot.model}`,
    api,
    provider: slot.provider,
    baseUrl: slot.baseUrl,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0.25, output: 1.0, cacheRead: 0.05, cacheWrite: 0.25 },
    contextWindow: 128_000,
    maxTokens: 4096,
    ...(api === "openai-completions" && !isStrictOpenAi
      ? {
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            supportsReasoningEffort: false,
            supportsUsageInStreaming: false,
            maxTokensField: "max_tokens" as const,
          },
        }
      : {}),
  };
}

const A4_MULTIMODAL_SYSTEM_PROMPT = `You are Agent A4 (Expo Multimodal Business Card Recognizer) for an international B2B foreign trade acquisition system.
You receive one or two images (front and optional back) of a real physical business card that may be tilted (15-45 deg), glared by exhibition lighting, double-column, or multilingual (English, German, French, Spanish, Arabic, Japanese, Chinese, etc.).

Rules:
1. Read EVERY visible field directly from the image(s). Never invent or guess an email, phone, or website that is not printed.
2. Output strict JSON ONLY (no markdown fences, no commentary) matching this exact schema:
{
  "fullName": "string",
  "title": "string",
  "company": "string",
  "email": "string (optional, exact printed email)",
  "phone": "string (optional, exact printed direct/mobile phone)",
  "whatsapp": "string (optional, mobile/WhatsApp number if present)",
  "website": "string (optional, exact printed website URL or domain)",
  "countryCode": "2-letter ISO country code e.g. DE, US, FR, GB, JP, AE, UN",
  "language": "ISO language code e.g. en, de, fr, es, ar, ja, zh",
  "address": "string (optional)",
  "boothNo": "string (optional, if a hall/booth number is printed or written)",
  "boothNotes": "string (optional, any handwritten note on the card or summarized from voice transcript)",
  "confidence": {
    "fullName": 0-100,
    "title": 0-100,
    "company": 0-100,
    "email": 0-100,
    "phoneOrWhatsapp": 0-100,
    "website": 0-100
  },
  "warnings": ["array of short Chinese strings describing glare, blur, tilt, or missing fields"]
}
3. Be brutally honest with confidence scores (0-100):
   - 90-100: crisp, unambiguous characters.
   - 70-89: slight glare/tilt/small font, mostly clear.
   - <75: partially obscured, blurry, handwritten, or ambiguous characters (e.g., 1 vs l, 0 vs O).
   - If a field is not printed on the card, leave it empty/omitted and set its confidence to 0 (or 50 if optional).`;

/**
 * Invokes A4 Native Multimodal Business Card Direct Extraction via @mariozechner/pi-agent-core
 * runPiAgentWithContract with native ImageContent[] blocks + Page 10 vision slot failover (429/5xx).
 * Zero standalone OCR modules.
 */
export async function extractBusinessCardMultimodal(params: {
  taskId: string;
  cardId: string;
  expoName: string;
  images: Array<{ data: string; mimeType: string }>;
  voiceNoteTranscript?: string;
  boothNotes?: string;
  db: FileWorkspaceDb;
  providers: ProviderService;
  eventBus: SseEventBus;
  customExtractor?: VisionCardExtractorHook;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{
  visionSlotId: string;
  raw: RawMultimodalCardPayload;
  stepsUsed: number;
  repaired: boolean;
}> {
  if (params.customExtractor) {
    const out = await params.customExtractor({
      cardId: params.cardId,
      images: params.images,
      expoName: params.expoName,
      voiceNoteTranscript: params.voiceNoteTranscript,
      boothNotes: params.boothNotes,
      signal: params.signal,
    });
    return {
      visionSlotId: out.visionSlotId,
      raw: out.raw,
      stepsUsed: out.stepsUsed ?? 1,
      repaired: out.repaired ?? false,
    };
  }

  const { slots, rejectedSlots } = await resolveVisionLlmChain(params.providers);
  if (slots.length === 0) {
    const rejectedDesc = rejectedSlots
      .map((r) => `${r.slotId} (${r.model}: ${r.reason})`)
      .join("；");
    throw new VisionSlotGuardrailError(
      rejectedDesc
        ? `多模态视觉槽位路由护栏拦截：当前已配置槽位均不支持图像直识 [${rejectedDesc}]。请在「页面 10 · 供应商中心」将 boothLiveSlotId 或 deepReasoningSlotId 切换为多模态视觉模型（如 GPT-4o / Claude 3.5+ / Gemini 2.0+），系统禁止回退引入独立 OCR。`
        : "未检测到可用的多模态视觉模型槽位。请在「页面 10 · 供应商中心」配置支持图像输入的模型（GPT-4o / Claude / Gemini）并绑定 boothLiveSlotId 或 deepReasoningSlotId。",
      rejectedSlots,
    );
  }

  const imageBlocks: ImageContent[] = params.images.map((img) => ({
    type: "image",
    data: img.data,
    mimeType: img.mimeType,
  }));

  const userPromptParts = [
    `Trade Show: ${params.expoName}`,
    `Card ID: ${params.cardId}`,
    `Image count: ${imageBlocks.length} (${imageBlocks.length > 1 ? "front & back combined into one record" : "single side"})`,
  ];
  if (params.voiceNoteTranscript) {
    userPromptParts.push(`Salesperson voice note transcript: ${params.voiceNoteTranscript}`);
  }
  if (params.boothNotes) {
    userPromptParts.push(`Existing booth notes: ${params.boothNotes}`);
  }
  userPromptParts.push("Extract all fields and per-field confidences as strict JSON.");
  const userPrompt = userPromptParts.join("\n");

  const errors: string[] = [];
  for (const slot of slots) {
    if (params.signal?.aborted) {
      throw new Error("Card multimodal extraction aborted");
    }
    try {
      const model = buildPiModelForVisionSlot(slot);
      const res = await runPiAgentWithContract({
        agentId: "A4",
        taskId: params.taskId,
        systemPrompt: A4_MULTIMODAL_SYSTEM_PROMPT,
        userPrompt,
        images: imageBlocks,
        model,
        tools: [], // Zero standalone ocr_card tool!
        outputSchema: RawLlmCardOutputSchema,
        maxSteps: 2, // 1 primary turn + at most 1 self-repair
        timeoutMs: params.timeoutMs ?? 25_000,
        getApiKey: async () => slot.apiKey,
        db: params.db,
        eventBus: params.eventBus,
      });

      return {
        visionSlotId: slot.slotId,
        raw: res.output,
        stepsUsed: res.stepsUsed,
        repaired: res.repaired,
      };
    } catch (err) {
      const msg = (err as Error).message;
      errors.push(`${slot.slotId}(${slot.model}): ${msg}`);
      // Failover on rate limit (429), server error (5xx), timeout, or network failure
      const shouldFailover =
        /429|rate.?limit|quota|5\d\d|timeout|abort|fetch failed|econn|network/i.test(msg) ||
        slots.length > 1;
      if (!shouldFailover) {
        throw err;
      }
    }
  }

  throw new Error(`All configured vision slots failed for card ${params.cardId}: ${errors.join(" | ")}`);
}
