export function createTimestamp() {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function createId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizeSettings(settings) {
  const { apiKey, ...rest } = settings;
  return rest;
}

export function exportSession({ transcriptChunks, suggestionBatches, chatMessages, settings }) {
  const transcript = transcriptChunks.map((chunk) => ({
    timestamp: chunk.timestamp,
    createdAt: chunk.createdAt,
    text: chunk.text,
  }));

  const suggestions = suggestionBatches.map((batch) => ({
    timestamp: batch.label,
    createdAt: batch.createdAt,
    source: batch.source,
    mode: batch.mode || "general",
    phase: batch.phase || "middle",
    summary: batch.summary,
    suggestions: batch.suggestions.map((suggestion) => ({
      type: suggestion.type,
      title: suggestion.title,
      preview: suggestion.preview,
      reason: suggestion.reason,
    })),
  }));

  const chat = chatMessages.map((message) => ({
    timestamp: message.timestamp,
    role: message.role,
    source: message.source || "chat",
    title: message.title || null,
    content: message.content,
  }));

  const payload = {
    exportedAt: new Date().toISOString(),
    settings: sanitizeSettings(settings),
    transcript: {
      totalChunks: transcript.length,
      fullText: transcript.map((chunk) => `[${chunk.timestamp}] ${chunk.text}`).join("\n"),
      entries: transcript,
    },
    suggestions: {
      totalBatches: suggestions.length,
      entries: suggestions,
    },
    chat: {
      totalMessages: chat.length,
      entries: chat,
    },
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `live-suggestion-session-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Failed to convert audio to base64."));
        return;
      }

      resolve(result.split(",")[1] || "");
    };
    reader.onerror = () => reject(new Error("Failed to read audio chunk."));
    reader.readAsDataURL(blob);
  });
}

export function preferredMimeType() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  return options.find((type) => window.MediaRecorder?.isTypeSupported?.(type)) || "";
}

export function fileExtensionForMimeType(mimeType) {
  return mimeType.includes("ogg") ? "ogg" : "webm";
}
