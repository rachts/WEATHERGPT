# WeatherGPT Bharat — Fix Pack for Antigravity (2026-12-09)

Repo: /Users/macbookair/CODING/WEATHERGPT (already open in Antigravity)
Source: external deep review shared by Rachit on 2026-12-09, cross-checked by Muse against the actual files on 2026-12-09.
Verified by Muse before writing this prompt:
- lib/ai/models.ts defaults to "gemini-3.8-flash", no rolling alias
- app/api/chat/route.ts has NO maxDuration, passes messages unfiltered to streamText, and on LLM error only returns the "provider temporarily unavailable" string — no deterministic fallback
- lib/services/weather-data.ts: imdQuality is computed BEFORE issueTime and ignores staleness
- app/api/realtime/route.ts has NO maxDuration
- app/api/health/ has route.ts, database/, providers/ — NO llm/ route
- package.json pins zod ^3.22.4

## Do these code changes ONLY. Do not change env vars, do not deploy, do not commit.

### 1. lib/ai/models.ts
Change the Gemini default to the rolling alias:
`const modelName = process.env.GEMINI_MODEL || "gemini-flash-latest";`
Keep the GEMINI_MODEL override working. Update the stale comment about Gemini 2.0 Flash.

### 2. app/api/chat/route.ts
a) Add `export const maxDuration = 60;` next to `export const dynamic = "force-dynamic";`
b) Filter empty messages before streamText:
   `const modelMessages = messages.filter((m) => m.content.trim().length > 0);`
   and pass modelMessages to streamText.
c) LLM failure must fall back to the existing generateDeterministicBriefing() instead of leaving the user with only the error string. Adapt the review's createUIMessageStream pattern to the installed ai@7.0.99 SDK — do NOT blindly copy it if the installed types differ. Requirements:
   - If the LLM stream produces no text and errors, stream the deterministic briefing for activeDistrict as a normal UI message stream and persist it with persistChatExchange.
   - If the LLM succeeds, behaviour is unchanged (tools, stopWhen isStepCount(3), onFinish persist).
   - Keep the crisis interceptor, rate limiting, and session logic untouched.

### 3. New file app/api/health/llm/route.ts
Health check that calls generateText with "Reply with the single word: ok", maxOutputTokens 8, using getLanguageModel(). Return:
- {status:"offline_mode", ...} as 200 JSON if no model is configured
- {status:"healthy", model, latencyMs, sample} on success
- {status:"unavailable", model, error} with 503 on failure
Set dynamic="force-dynamic" and maxDuration=30. Use straight ASCII quotes only.

### 4. lib/services/weather-data.ts — freshness guard
In fetchImdWeather, compute issueTime BEFORE imdQuality. If the observation is older than 3 hours, downgrade quality to "ESTIMATED":
obsAgeMs = issueTime ? Date.now() - new Date(issueTime).getTime() : Infinity
isStale = obsAgeMs > 3*3600*1000
imdQuality = (isFarStation || isRainEstimated || isStale) ? "ESTIMATED" : "OBSERVED"
Make sure radarNowcast status/summary follow from imdQuality as they already do. Do not change any other logic.

### 5. Gate Judge Mode in production
Find the actual code that handles judgeMode / mock alert injection (grep the repo for "judgeMode", "/api/alerts/mock", "mock" under app/api/alerts and lib/services/alerts). The review named a function injectJudgeSevereAlert that Muse could not confirm by filename search — locate the real handler.
Gate it: if isProduction() (from lib/config/environment.ts, already exists) and process.env.ENABLE_JUDGE_DEMO !== "true", reject/throw so no fake severe alert can be injected or persisted in production. Do not break the judge demo when ENABLE_JUDGE_DEMO=true or in non-production.

### 6. app/api/realtime/route.ts
Add `export const maxDuration = 300;` next to dynamic="force-dynamic".

### 7. package.json
Change zod from "^3.22.4" to "^3.25.76". Do not run a full dependency upgrade; update the lockfile entry for zod only if npm does it cleanly with `npm install zod@^3.25.76`, otherwise just edit package.json and report it.

### 8. Doc drift (light touch)
- README.md: replace the stale "@google/genai" mention with "@ai-sdk/google" if present.
- DEPLOYMENT.md: fix the documented default Gemini model to gemini-flash-latest, and fix the API key format note — AI Studio now issues restricted keys (AQ.-prefixed), old AIza... unrestricted keys stop working. Do not rewrite the whole docs.

### 9. Do NOT do these (env fixes, Rachit + Muse handle separately)
- Supabase DATABASE_URL pooler switch in Vercel
- Fresh GEMINI_API_KEY in Vercel / deleting GEMINI_MODEL override in Vercel
- Upstash vars in Vercel
- Removing .opencode/ from the repo — flag it in your report if it exists, do not delete it in this pass.

## Verify before reporting done
Run: npm run typecheck, npm run build, npm run test
Report pass/fail for each, list every file changed, and flag anything you adapted differently from this prompt and why.
