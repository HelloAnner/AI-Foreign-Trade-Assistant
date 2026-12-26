import { Agent, type AgentEvent, type AgentTool } from "@mariozechner/pi-agent-core";
import { type Model } from "@mariozechner/pi-ai";
import { z } from "zod";
import type { S0FileStore } from "./store.js";

export interface ResolvedLlmConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  apiStyle: "openai-completions" | "anthropic" | "gemini";
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/**
 * Resolves the active LLM provider configuration from (1) explicit override,
 * (2) encrypted secrets in data/config/, or (3) environment variables.
 */
export async function resolveLlmConfig(
  store?: S0FileStore,
  override?: Partial<ResolvedLlmConfig>,
): Promise<ResolvedLlmConfig | null> {
  if (override?.apiKey && override?.model) {
    const provider = override.provider || "openai-compatible";
    return {
      provider,
      baseUrl: normalizeBaseUrl(override.baseUrl || inferDefaultBaseUrl(provider)),
      apiKey: override.apiKey,
      model: override.model,
      apiStyle: inferApiStyle(provider, override.baseUrl),
    };
  }

  // Try encrypted secrets in data/config/
  if (store) {
    const secrets = await store.readEncryptedSecrets();
    const llmBlock = (secrets.llm || secrets.defaultLlm) as Record<string, unknown> | undefined;
    if (llmBlock && typeof llmBlock.apiKey === "string" && llmBlock.apiKey.trim()) {
      const provider = String(llmBlock.provider || "openai-compatible");
      const baseUrl = String(llmBlock.baseUrl || inferDefaultBaseUrl(provider));
      const model = String(llmBlock.model || inferDefaultModel(provider));
      return {
        provider,
        baseUrl: normalizeBaseUrl(baseUrl),
        apiKey: llmBlock.apiKey.trim(),
        model,
        apiStyle: inferApiStyle(provider, baseUrl),
      };
    }
  }

  // Fallback to environment variables (ordered by explicit generic config -> fast B2B models)
  if (process.env.LLM_API_KEY && process.env.LLM_BASE_URL) {
    return {
      provider: "openai-compatible",
      baseUrl: normalizeBaseUrl(process.env.LLM_BASE_URL),
      apiKey: process.env.LLM_API_KEY.trim(),
      model: process.env.LLM_MODEL_NAME || "gpt-4o-mini",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return {
      provider: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: process.env.DEEPSEEK_API_KEY.trim(),
      model: process.env.DEEPSEEK_MODEL_NAME || "deepseek-chat",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: process.env.OPENAI_API_KEY.trim(),
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: process.env.OPENROUTER_API_KEY.trim(),
      model: process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.KIMI_API_KEY) {
    return {
      provider: "kimi",
      baseUrl: "https://api.moonshot.cn/v1",
      apiKey: process.env.KIMI_API_KEY.trim(),
      model: "moonshot-v1-8k",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.GLM_API_KEY) {
    return {
      provider: "glm",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: process.env.GLM_API_KEY.trim(),
      model: "glm-4-flash",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: process.env.GEMINI_API_KEY.trim(),
      model: "gemini-2.0-flash",
      apiStyle: "openai-completions",
    };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return {
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: process.env.ANTHROPIC_API_KEY.trim(),
      model: "claude-3-5-haiku-latest",
      apiStyle: "anthropic",
    };
  }

  return null;
}

export function inferDefaultBaseUrl(provider: string): string {
  switch (provider.toLowerCase()) {
    case "openai":
      return "https://api.openai.com/v1";
    case "deepseek":
      return "https://api.deepseek.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    case "anthropic":
      return "https://api.anthropic.com";
    case "gemini":
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "kimi":
    case "moonshot":
      return "https://api.moonshot.cn/v1";
    case "glm":
    case "zhipu":
      return "https://open.bigmodel.cn/api/paas/v4";
    case "doubao":
    case "volcengine":
      return "https://ark.cn-beijing.volces.com/api/v3";
    default:
      return "https://api.openai.com/v1";
  }
}

export function inferDefaultModel(provider: string): string {
  switch (provider.toLowerCase()) {
    case "deepseek":
      return "deepseek-chat";
    case "anthropic":
      return "claude-3-5-sonnet-latest";
    case "gemini":
    case "google":
      return "gemini-2.0-flash";
    case "openrouter":
      return "openai/gpt-4o-mini";
    case "kimi":
      return "moonshot-v1-8k";
    case "glm":
      return "glm-4-flash";
    default:
      return "gpt-4o-mini";
  }
}

function inferApiStyle(
  provider: string,
  baseUrl?: string,
): "openai-completions" | "anthropic" | "gemini" {
  const p = provider.toLowerCase();
  if (p === "anthropic" && !(baseUrl && baseUrl.includes("/v1"))) {
    return "anthropic";
  }
  return "openai-completions";
}

/**
 * Builds a Pi-AI Model descriptor for OpenAI-compatible or Anthropic endpoints.
 */
export function buildPiModel(config: ResolvedLlmConfig): Model<any> {
  if (config.apiStyle === "anthropic") {
    return {
      id: config.model,
      name: config.model,
      api: "anthropic-messages",
      provider: config.provider,
      baseUrl: config.baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    };
  }

  return {
    id: config.model,
    name: config.model,
    api: "openai-completions",
    provider: config.provider,
    baseUrl: config.baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

/**
 * Runs a bounded Pi Agent ReAct loop with deterministic outer skeleton constraints:
 * - maxSteps tool-call budget gate via `beforeToolCall`
 * - hard timeout via AbortController
 * - fine-grained lifecycle event forwarding for SSE
 */
export async function runPiAgentLoop(options: {
  llmConfig: ResolvedLlmConfig;
  systemPrompt: string;
  userPrompt: string;
  tools: AgentTool<any>[];
  maxSteps?: number;
  timeoutMs?: number;
  onEvent?: (event: AgentEvent) => void;
}): Promise<{ finalText: string; toolCallsExecuted: number; errorMessage?: string }> {
  const maxSteps = options.maxSteps ?? 5;
  const timeoutMs = options.timeoutMs ?? 20000;
  let toolCallsExecuted = 0;

  const agent = new Agent({
    initialState: {
      systemPrompt: options.systemPrompt,
      model: buildPiModel(options.llmConfig),
      thinkingLevel: "off",
      tools: options.tools,
    },
    getApiKey: () => options.llmConfig.apiKey,
    beforeToolCall: async () => {
      if (toolCallsExecuted >= maxSteps) {
        return {
          block: true,
          reason: `Tool call budget exhausted (maxSteps=${maxSteps}). Produce final structured JSON answer immediately.`,
        };
      }
      toolCallsExecuted += 1;
      return undefined;
    },
  });

  if (options.onEvent) {
    agent.subscribe((ev) => {
      options.onEvent?.(ev);
    });
  }

  const timer = setTimeout(() => {
    agent.abort();
  }, timeoutMs);

  try {
    await agent.prompt(options.userPrompt);
    await agent.waitForIdle();
  } finally {
    clearTimeout(timer);
  }

  // Extract final assistant text from transcript
  const messages = agent.state.messages;
  let finalText = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg && msg.role === "assistant" && Array.isArray(msg.content)) {
      const textParts = msg.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text);
      if (textParts.length > 0) {
        finalText = textParts.join("\n").trim();
        break;
      }
    }
  }

  return {
    finalText,
    toolCallsExecuted,
    errorMessage: agent.state.errorMessage,
  };
}

/**
 * Extracts a JSON object from an LLM response (handles ```json fences or raw JSON).
 */
export function extractJsonFromText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced && fenced[1] ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Unable to parse JSON object from LLM response");
  }
}

/**
 * Fast, direct OpenAI-compatible or Anthropic JSON completion with Zod validation
 * and 1x automatic self-repair retry on schema validation errors.
 */
export async function completeStructuredJson<TOutput, TInput = unknown>(options: {
  llmConfig: ResolvedLlmConfig;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>;
  timeoutMs?: number;
  maxTokens?: number;
}): Promise<TOutput> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxTokens = options.maxTokens ?? 2600;

  async function callOnce(messages: Array<{ role: "system" | "user" | "assistant"; content: string }>): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (options.llmConfig.apiStyle === "anthropic") {
        const systemMsg = messages.find((m) => m.role === "system")?.content || "";
        const nonSystem = messages.filter((m) => m.role !== "system");
        const res = await fetch(`${options.llmConfig.baseUrl}/v1/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": options.llmConfig.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: options.llmConfig.model,
            max_tokens: maxTokens,
            system: systemMsg,
            messages: nonSystem,
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
        }
        const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
        return (data.content || [])
          .filter((b) => b.type === "text" && b.text)
          .map((b) => b.text)
          .join("\n");
      }

      const endpoint = options.llmConfig.baseUrl.endsWith("/chat/completions")
        ? options.llmConfig.baseUrl
        : `${options.llmConfig.baseUrl}/chat/completions`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.llmConfig.apiKey}`,
        },
        body: JSON.stringify({
          model: options.llmConfig.model,
          temperature: 0.2,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          messages,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        // Retry once without response_format if provider rejects json_object
        const bodyText = await res.text();
        if (res.status === 400 && bodyText.toLowerCase().includes("response_format")) {
          const fallbackRes = await fetch(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${options.llmConfig.apiKey}`,
            },
            body: JSON.stringify({
              model: options.llmConfig.model,
              temperature: 0.2,
              max_tokens: maxTokens,
              messages,
            }),
            signal: controller.signal,
          });
          if (!fallbackRes.ok) {
            throw new Error(`LLM HTTP ${fallbackRes.status}: ${(await fallbackRes.text()).slice(0, 240)}`);
          }
          const fbData = (await fallbackRes.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          return fbData.choices?.[0]?.message?.content || "";
        }
        throw new Error(`LLM HTTP ${res.status}: ${bodyText.slice(0, 240)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content || "";
    } finally {
      clearTimeout(timer);
    }
  }

  const baseMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: options.systemPrompt },
    { role: "user", content: options.userPrompt },
  ];

  const firstRaw = await callOnce(baseMessages);
  try {
    const parsed = extractJsonFromText(firstRaw);
    return options.schema.parse(parsed);
  } catch (err) {
    // 1x deterministic self-repair loop per Architecture v4 Section 3.2
    const repairRaw = await callOnce([
      ...baseMessages,
      { role: "assistant", content: firstRaw.slice(0, 3500) },
      {
        role: "user",
        content: `Your JSON failed schema validation: ${(err as Error).message}. Return ONLY a valid JSON object matching the exact schema with no markdown commentary.`,
      },
    ]);
    const repaired = extractJsonFromText(repairRaw);
    return options.schema.parse(repaired);
  }
}
