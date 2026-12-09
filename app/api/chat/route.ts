// WeatherGPT — Conversational AI Chat API Route (Vercel AI SDK)
// Streams tool-calling meteorologist responses with multi-turn conversation memory.

import { NextRequest, NextResponse } from "next/server";
import { streamText, createUIMessageStream, createUIMessageStreamResponse, isStepCount, type ModelMessage } from "ai";
import { getLanguageModel, MODEL_GENERATION_CONFIG } from "@/lib/ai/models";
import { METEOROLOGIST_SYSTEM_PROMPT } from "@/lib/ai/prompts";
import { getWeather } from "@/lib/ai/tools";
import { getDistrictWeather } from "@/lib/services/weather-data";
import { isRateLimited, getRateLimitConfig, buildRateLimitIdentifier } from "@/lib/utils/rate-limit";
import { logger } from "@/lib/utils/logger";
import { prisma } from "@/lib/prisma";
import { DEFAULT_DISTRICT } from "@/lib/config/constants";
import {
  detectMessageLanguage,
  extractLocationAndTime,
  mapToIMDDistrict,
  fetchIMDData,
  buildConversationalPrompt,
} from "@/lib/ai/pipeline";
import { detectCrisisMessage } from "@/lib/services/query-pipeline";
import { getOrCreateChatSession, persistChatExchange } from "@/lib/services/chat-session";

import { z } from "zod";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const chatMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]).default("user"),
  content: z.unknown().optional(),
  parts: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
}).transform(({ role, content, parts }) => {
  if (typeof content === "string") return { role, content };
  if (content && typeof content === "object" && "text" in content && typeof (content as { text: unknown }).text === "string") {
    return { role, content: (content as { text: string }).text };
  }
  const text = parts?.filter((part) => part.type === "text" && part.text).map((part) => part.text).join("") || "";
  return { role, content: text };
});

const chatRequestSchema = z.object({
  messages: z.array(chatMessageSchema).optional(),
  query: z.string().optional(),
  sessionId: z.string().optional(),
  district: z.string().optional(),
});

/**
 * Extracts a district name mentioned in conversation history, or returns fallback.
 */
function resolveDistrictFromMessages(
  messages: Array<{ role: string; content: string }>,
  defaultDistrict = DEFAULT_DISTRICT
): string {
  const commonDistricts = [
    "Kolkata", "Raigad", "Mumbai", "Pune", "Ludhiana", "Chennai", "Delhi",
    "Bengaluru", "Hyderabad", "Ahmedabad", "Jaipur", "Lucknow", "Patna",
    "Bhopal", "Nagpur", "Indore", "Thane", "Nashik", "Amritsar", "Coimbatore"
  ];

  // Scan backwards from latest user message
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = messages[i].content || "";
    for (const dist of commonDistricts) {
      const regex = new RegExp(`\\b${dist}\\b`, "i");
      if (regex.test(text)) {
        return dist;
      }
    }
  }

  return defaultDistrict;
}

/**
 * Deterministic conversational natural-language synthesizer for offline/mock mode
 * when no LLM provider API key is configured.
 */
async function generateDeterministicBriefing(
  messages: Array<{ role: string; content: string }>,
  district: string
): Promise<string> {
  const latestMessage = messages[messages.length - 1]?.content || "";
  const queryLower = latestMessage.toLowerCase();

  // Retrieve official weather telemetry directly
  const weatherResult = await getDistrictWeather({ district });

  if (!weatherResult || !weatherResult.current) {
    return `Live observation telemetry from the IMD weather observatory for ${district} is temporarily unreachable right now. Please check back in a few minutes, or choose a nearby district.`;
  }

  const { current, forecastDaily, state } = weatherResult;
  const isTomorrow = queryLower.includes("tomorrow") || queryLower.includes("कल");
  const isDayAfter =
    queryLower.includes("day after") ||
    queryLower.includes("परसों") ||
    queryLower.includes("next day");

  // Determine targeted day from forecast
  let targetDay = forecastDaily?.[0];
  let timeLabel = "today";

  if (isDayAfter && forecastDaily?.[2]) {
    targetDay = forecastDaily[2];
    timeLabel = `${targetDay.day} (${targetDay.date})`;
  } else if (isTomorrow && forecastDaily?.[1]) {
    targetDay = forecastDaily[1];
    timeLabel = `tomorrow (${targetDay.day})`;
  }

  let briefingText = "";

  // Token-based Unicode intent matching (prevents 'grain', 'drain', 'train' false positives)
  const isRainIntent = /(?:^|\s|[.,!?])(?:rain(?:ing|fall)?|बारिश|वर्षा|पाऊस|மழை)(?:\s|[.,!?]|$)/iu.test(queryLower);
  const isTempIntent = /(?:^|\s|[.,!?])(?:temp(?:erature)?|तापमान|hot|cold|गरमी|थंड|வெப்பநிலை)(?:\s|[.,!?]|$)/iu.test(queryLower);

  // Synthesize conversational response based on user intent
  if (isRainIntent) {
    const rainMm = targetDay?.rainfallMm ?? null;
    const rainChance = targetDay?.pop ?? (rainMm != null && rainMm > 0 ? 70 : 10);
    if ((rainMm != null && rainMm > 5) || rainChance > 60) {
      briefingText = `For **${district}** (${state}) ${timeLabel}, wet weather is anticipated with an expected rainfall of approximately **${rainMm ?? "variable"} mm** and a **${rainChance}%** probability of precipitation. If you are planning pesticide spraying or grain drying, it is strongly recommended to postpone field applications until conditions stabilize.`;
    } else {
      briefingText = `For **${district}** (${state}) ${timeLabel}, primarily dry conditions are forecast. Rain probability remains low at **${rainChance}%** with ${rainMm != null && rainMm > 0 ? `${rainMm} mm drizzle` : "no significant precipitation expected"}. Weather conditions will remain favorable for harvesting and routine agricultural tasks.`;
    }
  } else if (isTempIntent) {
    const min = targetDay?.tempMin ?? (current.temperature != null ? current.temperature - 4 : null);
    const max = targetDay?.tempMax ?? (current.temperature != null ? current.temperature + 3 : null);
    const tempRange = min != null && max != null ? `range between **${min}°C** and **${max}°C**` : (current.temperature != null ? `hover near **${current.temperature}°C**` : "remain seasonable");
    briefingText = `In **${district}** (${state}), temperatures ${timeLabel} are expected to ${tempRange} with ${targetDay?.condition?.toLowerCase() || current.condition?.toLowerCase() || "fair skies"}. Humidity will hover around **${current.humidity != null ? `${current.humidity}%` : "seasonal levels"}**.`;
  } else {

    // General comprehensive briefing
    const currentTempDisplay = current.temperature != null ? `a temperature of **${current.temperature}°C**` : "fair observation levels";
    const maxDayTemp = targetDay?.tempMax ?? current.temperature;
    const maxDayTempDisplay = maxDayTemp != null ? `reaching up to **${maxDayTemp}°C**` : "remaining in seasonal bounds";
    briefingText = `In **${district}** (${state}), current weather is **${current.condition}** with ${currentTempDisplay} and relative humidity at **${current.humidity != null ? `${current.humidity}%` : "seasonal values"}**. Winds are moving from the ${current.windDirection ?? "variable direction"} at **${current.windSpeed != null ? `${current.windSpeed} km/h` : "calm speeds"}**. Over the next 24–48 hours, conditions will remain predominantly ${targetDay?.condition?.toLowerCase() || "fair"}, with day temperatures ${maxDayTempDisplay}.`;
  }

  const stationName = weatherResult.radarNowcast?.station || `${district} Observatory`;
  const qualityTier = weatherResult.provenance?.quality || "OBSERVED";
  const providerName = weatherResult.provenance?.providerName || "IMD Open Data";
  const distance = weatherResult.stationDistanceKm != null
    ? `${weatherResult.stationDistanceKm} km`
    : "Local Station";

  const citationCard = `\n\n> 🛡️ **Evidence & Provenance**\n> **Observatory**: ${stationName} (${distance}) • **Quality**: \`${qualityTier}\` • **Source**: ${providerName}`;

  return briefingText + citationCard;
}

export async function POST(req: NextRequest) {
  const correlationId = crypto.randomUUID();
  const clientIp = req.headers.get("x-forwarded-for") || "unknown-ip";
  const headerSessionId = req.headers.get("x-session-id") || req.nextUrl?.searchParams?.get("sessionId") || undefined;

  try {
    let unvalidatedJson: unknown;
    try {
      unvalidatedJson = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body.", requestId: correlationId },
        { status: 400 }
      );
    }

    const parsed = chatRequestSchema.safeParse(unvalidatedJson);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_REQUEST_PAYLOAD",
            message: parsed.error.issues.map((i) => i.message).join(", "),
            requestId: correlationId,
          },
        },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const clientSessionId =
      (typeof body.sessionId === "string" && body.sessionId.trim()) || headerSessionId;

    // Rate limiting: keyed by sessionId + clientIp to protect rural users behind shared carrier NAT (M8)
    const rateLimitConfig = getRateLimitConfig("ai");
    const rateLimitKey = buildRateLimitIdentifier("chat", clientIp, clientSessionId);
    if (await isRateLimited(rateLimitKey, rateLimitConfig.maxRequests, rateLimitConfig.windowMs)) {
      return NextResponse.json(
        {
          error: {
            code: "RATE_LIMIT_EXCEEDED",
            message: "Too many chat requests. Please slow down.",
            requestId: correlationId,
          },
        },
        { status: 429 }
      );
    }

    // Normalizing messages from either standard useChat body or legacy payload
    let messages: Array<{ role: "user" | "assistant" | "system"; content: string }> = [];

    if (body.messages && body.messages.length > 0) {
      messages = body.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
    } else if (body.query && body.query.trim()) {
      messages = [{ role: "user", content: body.query.trim() }];
    } else {
      return NextResponse.json(
        { error: "A non-empty query or messages array is required.", requestId: correlationId },
        { status: 400 }
      );
    }

    const latestUserMessage = messages[messages.length - 1];
    const userQuery = latestUserMessage?.content || "";
    if (!userQuery.trim()) {
      return NextResponse.json(
        { error: "A non-empty text message is required.", requestId: correlationId },
        { status: 400 }
      );
    }

    // ------------------------------------------------------------------------
    // STAGE 1: Detect language (Per message, not per session)
    // ------------------------------------------------------------------------
    const detectedLang = detectMessageLanguage(userQuery);

    // Safety & Crisis Interception (Tele MANAS 14416)
    if (detectCrisisMessage(userQuery)) {
      const crisisText =
        detectedLang.code === "ta"
          ? "நீங்கள் அல்லது உங்களுக்குத் தெரிந்தவர்கள் மன உளைச்சலில் இருந்தால், தயவுசெய்து உடனடி உதவி பெறவும். இந்திய அரசு 24x7 இலவச உதவி எண்கள்:\n\n" +
            "- **டெலி-மானாஸ் (Tele MANAS)**: **14416** அல்லது **1800-891-4416**\n" +
            "- **கிசான் கால் சென்டர்**: **1800-180-1551**\n\n" +
            "நீங்கள் தனியாக இல்லை. உதவி எப்போதும் உள்ளது."
          : detectedLang.code === "hi" || detectedLang.code === "mr"
          ? "यदि आप या आपका कोई परिचित मानसिक तनाव, अवसाद या संकट से जूझ रहा है, तो कृपया तुरंत सहायता लें। भारत सरकार की 24x7 निःशुल्क हेल्पलाइन सेवाएँ:\n\n" +
            "- **टेली-मानस (Tele MANAS)**: **14416** या **1800-891-4416**\n" +
            "- **किसान कॉल सेंटर**: **1800-180-1551**\n\n" +
            "आप अकेले नहीं हैं। विशेषज्ञ परामर्शदाता सहायता के लिए सदैव उपलब्ध हैं।"
          : "If you or someone you know is experiencing severe emotional distress or despair, please reach out immediately. Government of India 24x7 toll-free helplines:\n\n" +
            "- **Tele MANAS**: **14416** or **1800-891-4416**\n" +
            "- **Kisan Call Centre**: **1800-180-1551**\n\n" +
            "You are not alone. Professional counselors are available 24x7.";

      const stream = new ReadableStream({
        start(controller) {
          const id = crypto.randomUUID();
          controller.enqueue({ type: "start" });
          controller.enqueue({ type: "start-step" });
          controller.enqueue({ type: "text-start", id });
          controller.enqueue({ type: "text-delta", id, delta: crisisText });
          controller.enqueue({ type: "text-end", id });
          controller.enqueue({ type: "finish-step" });
          controller.enqueue({ type: "finish", finishReason: "stop" });
          controller.close();
        },
      });

      return createUIMessageStreamResponse({ stream });
    }

    // ------------------------------------------------------------------------
    // STAGE 2: Extract location and time (Structured output plus history)
    // ------------------------------------------------------------------------
    const extracted = extractLocationAndTime(messages, userQuery);

    // ------------------------------------------------------------------------
    // STAGE 3: Map to IMD district (Fuzzy match plus aliases)
    // ------------------------------------------------------------------------
    const fallbackDistrict = resolveDistrictFromMessages(messages, body.district || DEFAULT_DISTRICT);
    const mapped = mapToIMDDistrict(extracted.rawLocation, fallbackDistrict);
    const activeDistrict = mapped.district;

    // ------------------------------------------------------------------------
    // STAGE 4: Fetch IMD data (Nowcast, forecast, or none)
    // ------------------------------------------------------------------------
    const imdData = await fetchIMDData(activeDistrict, extracted.timeHorizon, extracted.intent);

    // ------------------------------------------------------------------------
    // STAGE 5: Generate localized reply (One LLM call, native language)
    // ------------------------------------------------------------------------
    const systemPrompt = buildConversationalPrompt(
      detectedLang,
      activeDistrict,
      extracted.timeHorizon,
      imdData
    );

    // Resolve or reuse chat session for multi-turn continuity (M15)
    const activeSessionId = await getOrCreateChatSession(
      clientSessionId,
      userQuery.slice(0, 40),
      detectedLang.code
    );

    // Select Language Model (Gemini / OpenAI)
    const model = getLanguageModel();

    // If model is configured with valid API key, run Vercel AI SDK tool calling
    if (model) {
      const modelMessages = messages.filter((m) => m.content.trim().length > 0);
      const stream = createUIMessageStream({
        execute: async ({ writer }) => {
          let emittedText = false;
          let streamErrored = false;
          let emittedStart = false;
          const timeoutController = new AbortController();
          const timeoutId = setTimeout(() => {
            timeoutController.abort(
              new DOMException("LLM stream timed out after 25s", "TimeoutError")
            );
          }, 25_000);
          const llmAbortSignal = req.signal
            ? AbortSignal.any([req.signal, timeoutController.signal])
            : timeoutController.signal;

          try {
            const result = streamText({
              model,
              system: systemPrompt,
              messages: modelMessages as unknown as ModelMessage[],
              tools: { getWeather },
              temperature: MODEL_GENERATION_CONFIG.temperature,
              stopWhen: isStepCount(3),
              abortSignal: llmAbortSignal,
              onFinish: async ({ text }) => {
                if (streamErrored && !text.trim()) return;
                await persistChatExchange(activeSessionId, userQuery, text, {
                  intent: extracted.intent,
                });
              },
              onError: ({ error }) => {
                streamErrored = true;
                logger.warn("LLM streaming error intercepted", {
                  correlationId,
                  error: error instanceof Error ? error.message : String(error),
                });
              },
              onAbort: ({ reason }) => {
                logger.warn("LLM streaming aborted", {
                  correlationId,
                  timedOut: timeoutController.signal.aborted,
                  reason: reason instanceof Error ? reason.message : String(reason ?? "aborted"),
                });
                if (!emittedText) {
                  streamErrored = true;
                }
              },
            });

            const uiStream = result.toUIMessageStream({
              onError: (error) => {
                if (!streamErrored) {
                  logger.warn("LLM UI stream error sent to client", {
                    correlationId,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
                streamErrored = true;
                return "The weather AI provider is temporarily unavailable. Please try again, or remove the provider key to use offline demo mode.";
              },
            });

            const reader = uiStream.getReader();
            const timeoutAbortPromise = new Promise<{ timeoutAborted: true }>((resolve) => {
              if (timeoutController.signal.aborted) {
                resolve({ timeoutAborted: true });
                return;
              }
              timeoutController.signal.addEventListener(
                "abort",
                () => resolve({ timeoutAborted: true }),
                { once: true }
              );
            });
            try {
              while (true) {
                const outcome = await Promise.race([
                  reader.read().then((r) => ({ timeoutAborted: false as const, ...r })),
                  timeoutAbortPromise,
                ]);
                if (outcome.timeoutAborted) {
                  if (!emittedText) {
                    streamErrored = true;
                  }
                  await reader.cancel().catch(() => {});
                  break;
                }

                const { done, value } = outcome;
                if (done) break;

                if (value.type === "text-delta" && value.delta.length > 0) {
                  emittedText = true;
                }

                if (value.type === "error" || value.type === "abort") {
                  if (!emittedText) {
                    streamErrored = true;
                    await reader.cancel().catch(() => {});
                    break;
                  }
                }

                if (value.type === "start") {
                  emittedStart = true;
                }
                writer.write(value);
              }
            } finally {
              reader.releaseLock();
            }
          } catch (err) {
            streamErrored = true;
            logger.warn("LLM execution threw before completing stream", {
              correlationId,
              error: err instanceof Error ? err.message : String(err),
            });
          } finally {
            clearTimeout(timeoutId);
          }

          if (streamErrored && !emittedText && !req.signal?.aborted) {
            const fallbackText = await generateDeterministicBriefing(
              modelMessages,
              activeDistrict
            );

            await persistChatExchange(activeSessionId, userQuery, fallbackText, {
              intent: extracted.intent,
            });

            if (!emittedStart) {
              writer.write({ type: "start" });
            }
            const id = crypto.randomUUID();
            writer.write({ type: "start-step" });
            writer.write({ type: "text-start", id });
            writer.write({ type: "text-delta", id, delta: fallbackText });
            writer.write({ type: "text-end", id });
            writer.write({ type: "finish-step" });
            writer.write({ type: "finish", finishReason: "stop" });
          }
        },
        onError: (error) => {
          logger.warn("LLM UI stream wrapper error", {
            correlationId,
            error: error instanceof Error ? error.message : String(error),
          });
          return "The weather AI provider is temporarily unavailable. Please try again, or remove the provider key to use offline demo mode.";
        },
      });

      return createUIMessageStreamResponse({
        stream,
        headers: {
          "X-Session-Id": activeSessionId,
        },
      });
    }

    // 3. Fallback for offline / demo environments without API key
    // Resolves context across multi-turn messages and executes official getWeather tool

    const naturalLanguageResponse = await generateDeterministicBriefing(
      messages,
      activeDistrict
    );

    // Persist conversation exchange for multi-turn continuity
    persistChatExchange(activeSessionId, userQuery, naturalLanguageResponse, {
      intent: extracted.intent,
    }).catch(() => {});

    const stream = new ReadableStream({
      start(controller) {
        const id = crypto.randomUUID();
        controller.enqueue({ type: "text-start", id });

        // Stream tokens in natural conversational chunks
        const words = naturalLanguageResponse.split(" ");
        let index = 0;

        function pushChunk() {
          if (index < words.length) {
            const chunk = (index === 0 ? "" : " ") + words[index++];
            controller.enqueue({ type: "text-delta", id, delta: chunk });
            setTimeout(pushChunk, 15);
          } else {
            controller.enqueue({ type: "text-end", id });
            controller.enqueue({ type: "finish", finishReason: "stop" });
            controller.close();
          }
        }

        pushChunk();
      },
    });

    return createUIMessageStreamResponse({
      stream,
      headers: {
        "X-Session-Id": activeSessionId,
      },
    });
  } catch (error) {
    logger.error("Chat API processing failure", {
      correlationId,
      error: (error as Error).message,
    });

    return NextResponse.json(
      {
        error: {
          code: "CHAT_PROCESSING_ERROR",
          message: "Unable to process conversation at this time. Please try again.",
          requestId: correlationId,
        },
      },
      { status: 500 }
    );
  }
}
