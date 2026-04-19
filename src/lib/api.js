async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.details || payload.error || "Request failed");
  }

  return response.json();
}

export function requestTranscription({ apiKey, audioBase64, mimeType, filename, settings, durationMs }) {
  return postJson("/api/transcribe", {
    apiKey,
    audioBase64,
    mimeType,
    filename,
    durationMs,
    settings,
  });
}

export function requestSuggestions({ apiKey, transcriptChunks, settings, lastSuggestions }) {
  return postJson("/api/suggestions", { apiKey, transcriptChunks, settings, lastSuggestions });
}

export function requestChatAnswer({ apiKey, transcriptChunks, messages, prompt, settings, mode }) {
  return postJson("/api/chat", { apiKey, transcriptChunks, messages, prompt, settings, mode });
}

export async function streamChatAnswer({ apiKey, transcriptChunks, messages, prompt, settings, mode, onChunk }) {
  const response = await fetch("/api/chat/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ apiKey, transcriptChunks, messages, prompt, settings, mode }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.details || payload.error || "Streaming request failed");
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Streaming response body missing");
  }

  const decoder = new TextDecoder();
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    const chunk = decoder.decode(value, { stream: true });
    if (!chunk) {
      continue;
    }

    fullText += chunk;
    onChunk?.(chunk, fullText);
  }

  return { answer: fullText };
}
