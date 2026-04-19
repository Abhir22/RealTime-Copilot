import "dotenv/config";
import cors from "cors";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const port = process.env.PORT || 8787;
const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, "dist");
const distIndex = path.join(distDir, "index.html");

app.use(cors());
app.use(express.json({ limit: "25mb" }));

function assertApiKey(apiKey) {
  if (!apiKey || !apiKey.trim()) {
    const error = new Error("Groq API key is required.");
    error.status = 400;
    throw error;
  }
}

function jsonResponse(response, payload) {
  if (!response.ok) {
    const error = new Error(payload?.error?.message || "Groq request failed.");
    error.status = response.status;
    throw error;
  }

  return payload;
}

function buildRecentTranscript(chunks = [], count = 4) {
  return chunks
    .slice(-Math.max(1, Number(count) || 1))
    .map((chunk) => `[${chunk.timestamp}] ${chunk.text}`)
    .join("\n");
}

function buildTranscriptByWindow(chunks = [], windowMs = 60000, fallbackCount = 6) {
  const recent = chunks.filter((chunk) => {
    if (!chunk?.createdAt) {
      return false;
    }

    return Date.now() - new Date(chunk.createdAt).getTime() <= windowMs;
  });

  return buildRecentTranscript(recent.length ? recent : chunks, recent.length ? recent.length : fallbackCount);
}

function detectConversationMode(transcript = "") {
  const recent = transcript.toLowerCase();

  if (!recent.trim()) {
    return "general";
  }

  if (recent.includes("?")) {
    return "question";
  }

  if (
    recent.includes("we should") ||
    recent.includes("let's decide") ||
    recent.includes("next step") ||
    recent.includes("action item") ||
    recent.includes("decision")
  ) {
    return "decision";
  }

  if (
    recent.includes("i think") ||
    recent.includes("maybe") ||
    recent.includes("it seems") ||
    recent.includes("probably")
  ) {
    return "discussion";
  }

  return "general";
}

function detectConversationPhase(chunks = []) {
  const count = chunks.length;

  if (count <= 2) {
    return "early";
  }

  if (count <= 6) {
    return "middle";
  }

  return "late";
}

function extractSpecificityAnchors(transcript = "") {
  const matches = transcript.match(/\b([A-Z]{2,}(?:\s+[A-Z][a-z]+)?|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+|\d+\s*(?:days|weeks|months|hours|minutes|%|k|m)?|\bJEE\b(?:\s+Advanced)?|\bReact\b|\bNode\b|\bGroq\b)\b/g) || [];
  return [...new Set(matches.map((item) => item.trim()))].slice(0, 8);
}

function sanitizeSuggestionHistory(items = []) {
  return (Array.isArray(items) ? items : [])
    .slice(0, 9)
    .map((item) => ({
      title: item?.title || "Untitled",
      type: normalizeSuggestionType(item?.type),
      preview: item?.preview || "",
    }));
}

function normalizeSuggestionType(type) {
  if (type === "clarifier") {
    return "action_item";
  }

  if (type === "next_step") {
    return "action_item";
  }

  return type || "action_item";
}

function normalizeSuggestions(payload, transcript = "") {
  const suggestions = Array.isArray(payload?.suggestions) ? payload.suggestions.slice(0, 3) : [];

  if (suggestions.length === 3) {
    return {
      summary: payload.summary || "Fresh suggestions based on the latest transcript.",
      mode: payload.mode || "general",
      phase: payload.phase || "middle",
      suggestions: suggestions.map((item, index) => ({
        title: item.title || `Suggestion ${index + 1}`,
        type: normalizeSuggestionType(item.type),
        preview: item.preview || "No preview returned.",
        reason: item.reason || "No reason returned.",
      })),
    };
  }

  return {
    summary: "Fallback suggestions generated because the model response was incomplete.",
    mode: "general",
    phase: "middle",
    suggestions: [
      {
        title: "Clarify the decision",
        type: "action_item",
        preview: "Name the decision that needs to happen next and confirm what success looks like.",
        reason: "Live conversations usually improve when the next decision is explicit.",
      },
      {
        title: "Ask for the blocker",
        type: "question",
        preview: "Ask what is currently preventing progress and whether it is technical, operational, or timing-related.",
        reason: "This surfaces the most actionable constraint quickly.",
      },
      {
        title: "Push to the concrete case",
        type: "talking_point",
        preview: "Skip the abstract framing and move directly into the concrete example, use case, or decision that would make this discussion real.",
        reason: "A slightly bolder move can unlock a stalled or overly theoretical discussion.",
      },
    ],
  };
}

function parseSuggestionContent(content) {
  try {
    return JSON.parse(content);
  } catch {
    return null;
  }
}

function normalizeTranscriptText(text = "") {
  return text.toLowerCase().replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
}

function isLikelyShortClipHallucination(text = "", prompt = "", durationMs = 0) {
  const normalizedText = normalizeTranscriptText(text);
  if (!normalizedText) {
    return true;
  }

  if (durationMs >= 2000) {
    return false;
  }

  const normalizedPrompt = normalizeTranscriptText(prompt);
  if (normalizedPrompt && normalizedText.includes(normalizedPrompt.slice(0, 48))) {
    return true;
  }

  const genericHallucinations = new Set([
    "thank you",
    "thanks for watching",
    "you",
    "bye",
    "bye bye",
  ]);

  return genericHallucinations.has(normalizedText);
}

async function groqChatCompletion({ apiKey, model, messages, temperature = 0.2, maxTokens = 900, jsonMode = false }) {
  assertApiKey(apiKey);

  const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });

  const payload = await response.json();
  return jsonResponse(response, payload);
}

async function groqChatCompletionStream({ apiKey, model, messages, temperature = 0.2, maxTokens = 900 }) {
  assertApiKey(apiKey);

  const response = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(payload?.error?.message || "Groq stream request failed.");
    error.status = response.status;
    throw error;
  }

  return response;
}

async function groqTranscription({ apiKey, mimeType, audioBase64, filename, settings }) {
  assertApiKey(apiKey);

  const bytes = Buffer.from(audioBase64, "base64");
  const form = new FormData();
  form.append("model", settings.transcriptionModel);
  form.append("language", settings.transcriptionLanguage);
  form.append("temperature", "0");

  if (settings.transcriptionPrompt?.trim()) {
    form.append("prompt", settings.transcriptionPrompt.trim());
  }

  form.append("response_format", "json");
  form.append("file", new Blob([bytes], { type: mimeType }), filename);

  const response = await fetch(`${GROQ_BASE_URL}/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });

  const payload = await response.json();
  return jsonResponse(response, payload);
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/transcribe", async (req, res) => {
  try {
    const { apiKey, audioBase64, mimeType, filename, durationMs = 0, settings } = req.body || {};
    const result = await groqTranscription({ apiKey, audioBase64, mimeType, filename, settings });
    const text = result.text || "";
    if (isLikelyShortClipHallucination(text, settings?.transcriptionPrompt, Number(durationMs) || 0)) {
      res.json({ text: "" });
      return;
    }

    res.json({ text });
  } catch (error) {
    res.status(error.status || 500).json({
      error: "Failed to transcribe audio.",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.post("/api/suggestions", async (req, res) => {
  try {
    const { apiKey, transcriptChunks = [], settings, lastSuggestions = [] } = req.body || {};
    const recentTranscript = buildTranscriptByWindow(
      transcriptChunks,
      Number(settings.liveContextWindowMs) || 60000,
      settings.liveContextChunks,
    );
    const mode = detectConversationMode(recentTranscript);
    const phase = detectConversationPhase(transcriptChunks);
    const priorSuggestions = sanitizeSuggestionHistory(lastSuggestions);
    const anchors = extractSpecificityAnchors(recentTranscript);
    const completion = await groqChatCompletion({
      apiKey,
      model: settings.assistantModel,
      temperature: settings.liveSuggestionTemperature,
      maxTokens: 800,
      jsonMode: true,
      messages: [
        {
          role: "system",
          content: settings.liveSuggestionPrompt,
        },
        {
          role: "user",
          content: [
            `Task time: ${new Date().toISOString()}`,
            `Meeting type: ${settings.meetingType || "general"}`,
            `Conversation mode: ${mode}`,
            `Conversation phase: ${phase}`,
            `Recent transcript window (~${Math.round((Number(settings.liveContextWindowMs) || 60000) / 1000)}s):`,
            recentTranscript || "(no transcript yet)",
            "",
            "Specificity anchors from the transcript:",
            anchors.length ? anchors.join(", ") : "(none detected)",
            "",
            "Avoid repeating these recent suggestions unless the transcript meaningfully changed:",
            priorSuggestions.length ? JSON.stringify(priorSuggestions, null, 2) : "(none)",
            "",
            "Return a JSON object with exactly this shape:",
            '{"summary":"string","mode":"question|decision|discussion|general","phase":"early|middle|late","suggestions":[{"title":"string","type":"question|talking_point|answer|fact_check|action_item","preview":"string","reason":"string"}]}',
            "Return exactly 3 suggestions.",
            "Make exactly 1 of the 3 suggestions a little bolder, more opinionated, or more directional than the others while still being defensible.",
            "Why this matters should be encoded in the reason field, not by repeating the preview in different words.",
          ].join("\n"),
        },
      ],
    });

    const content = completion.choices?.[0]?.message?.content || "{}";
    const parsed = parseSuggestionContent(content);
    res.json(normalizeSuggestions(parsed, recentTranscript));
  } catch (error) {
    res.status(error.status || 500).json({
      error: "Failed to generate suggestions.",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.post("/api/chat", async (req, res) => {
  try {
    const { apiKey, transcriptChunks = [], messages = [], prompt = "", settings, mode = "chat" } = req.body || {};
    const transcriptWindow =
      mode === "suggestion_click" ? settings.expandedAnswerContextChunks : settings.chatContextChunks;
    const transcript = buildRecentTranscript(transcriptChunks, transcriptWindow);
    const recentMessages = messages
      .slice(-Math.max(1, Number(settings.chatHistoryMessages) || 1))
      .map((message) => `${message.role.toUpperCase()} [${message.timestamp}]: ${message.content}`)
      .join("\n");

    const systemPrompt =
      mode === "suggestion_click"
        ? settings.expandedAnswerPrompt
        : mode === "session_summary"
          ? settings.sessionSummaryPrompt
          : settings.chatPrompt;

    const completion = await groqChatCompletion({
      apiKey,
      model: settings.assistantModel,
      temperature: settings.chatTemperature,
      maxTokens: 1400,
      messages: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: [
            `Transcript window (${transcriptWindow} chunks):`,
            transcript || "(no transcript yet)",
            "",
            `Meeting type: ${settings.meetingType || "general"}`,
            "",
            `Recent chat window (${settings.chatHistoryMessages} messages):`,
            recentMessages || "(no chat yet)",
            "",
            "Current request:",
            prompt,
          ].join("\n"),
        },
      ],
    });

    res.json({
      answer: completion.choices?.[0]?.message?.content || "No answer returned.",
    });
  } catch (error) {
    res.status(error.status || 500).json({
      error: "Failed to generate chat response.",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

app.post("/api/chat/stream", async (req, res) => {
  try {
    const { apiKey, transcriptChunks = [], messages = [], prompt = "", settings, mode = "chat" } = req.body || {};
    const transcriptWindow =
      mode === "suggestion_click" ? settings.expandedAnswerContextChunks : settings.chatContextChunks;
    const transcript = buildRecentTranscript(transcriptChunks, transcriptWindow);
    const recentMessages = messages
      .slice(-Math.max(1, Number(settings.chatHistoryMessages) || 1))
      .map((message) => `${message.role.toUpperCase()} [${message.timestamp}]: ${message.content}`)
      .join("\n");
    const systemPrompt =
      mode === "suggestion_click"
        ? settings.expandedAnswerPrompt
        : mode === "session_summary"
          ? settings.sessionSummaryPrompt
          : settings.chatPrompt;

    const upstream = await groqChatCompletionStream({
      apiKey,
      model: settings.assistantModel,
      temperature: settings.chatTemperature,
      maxTokens: 1400,
      messages: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: [
            `Transcript window (${transcriptWindow} chunks):`,
            transcript || "(no transcript yet)",
            "",
            `Meeting type: ${settings.meetingType || "general"}`,
            "",
            `Recent chat window (${settings.chatHistoryMessages} messages):`,
            recentMessages || "(no chat yet)",
            "",
            "Current request:",
            prompt,
          ].join("\n"),
        },
      ],
    });

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Transfer-Encoding", "chunked");

    const reader = upstream.body?.getReader();
    const decoder = new TextDecoder();

    if (!reader) {
      throw new Error("No stream body returned.");
    }

    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) {
          continue;
        }

        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") {
          continue;
        }

        const payload = JSON.parse(data);
        const chunk = payload.choices?.[0]?.delta?.content || "";
        if (chunk) {
          res.write(chunk);
        }
      }
    }

    res.end();
  } catch (error) {
    if (!res.headersSent) {
      res.status(error.status || 500).json({
        error: "Failed to stream chat response.",
        details: error instanceof Error ? error.message : "Unknown error",
      });
      return;
    }

    res.end();
  }
});

if (fs.existsSync(distIndex)) {
  app.use(express.static(distDir));

  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }

    res.sendFile(distIndex);
  });
} else {
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }

    res.redirect("http://localhost:5173");
  });
}

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`Live suggestion server listening on http://localhost:${port}`);
  });
}

export default app;
