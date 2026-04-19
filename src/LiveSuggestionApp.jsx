import { useEffect, useRef, useState } from "react";
import { SettingsPanel } from "./components/SettingsPanel";
import { DEFAULT_SETTINGS } from "./defaultSettings";
import { requestChatAnswer, requestSuggestions, requestTranscription, streamChatAnswer } from "./lib/api";
import {
  createId,
  createTimestamp,
  exportSession,
  fileExtensionForMimeType,
  preferredMimeType,
  toBase64,
} from "./liveSessionUtils";

const MIN_TRANSCRIPT_CHARS_FOR_SUGGESTIONS = 100;
const SUMMARY_REFRESH_MS = 180000;
const MIN_CLIP_DURATION_MS = 1200;

const SUGGESTION_TYPE_META = {
  question: { label: "Question", className: "question" },
  talking_point: { label: "Talking Point", className: "talking-point" },
  answer: { label: "Answer", className: "answer" },
  fact_check: { label: "Fact-check", className: "fact-check" },
  action_item: { label: "Action Item", className: "action-item" },
  next_step: { label: "Action Item", className: "action-item" },
  clarifier: { label: "Action Item", className: "action-item" },
};

function buildRecentTranscriptText(chunks, count) {
  return chunks
    .slice(-Math.max(1, Number(count) || 1))
    .map((chunk) => `[${chunk.timestamp}] ${chunk.text}`)
    .join("\n");
}

function createTranscriptFingerprint(text) {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function cloneSuggestionsForBatch(suggestions) {
  return suggestions.map((suggestion) => ({
    ...suggestion,
    id: createId("suggestion"),
  }));
}

function formatSuggestionType(type) {
  return SUGGESTION_TYPE_META[type]?.label || "Suggestion";
}

function suggestionTypeClass(type) {
  return SUGGESTION_TYPE_META[type]?.className || "action-item";
}

function flattenRecentSuggestions(batches, batchCount = 3) {
  return batches.slice(0, batchCount).flatMap((batch) => batch.suggestions || []);
}

export default function LiveSuggestionApp() {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [transcriptChunks, setTranscriptChunks] = useState([]);
  const [suggestionBatches, setSuggestionBatches] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [draftQuestion, setDraftQuestion] = useState("");
  const [status, setStatus] = useState("Paste a Groq API key in Settings to begin.");

  const transcriptRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioPartsRef = useRef([]);
  const flushTimerRef = useRef(null);
  const transcriptChunksRef = useRef([]);
  const chatMessagesRef = useRef([]);
  const suggestionBatchesRef = useRef([]);
  const isFlushingRef = useRef(false);
  const mimeTypeRef = useRef("");
  const lastSuggestionFingerprintRef = useRef("");
  const summaryMessageIdRef = useRef("");
  const lastSummaryAtRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const chunkStartedAtRef = useRef(0);

  useEffect(() => {
    transcriptChunksRef.current = transcriptChunks;
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [transcriptChunks]);

  useEffect(() => {
    chatMessagesRef.current = chatMessages;
  }, [chatMessages]);

  useEffect(() => {
    suggestionBatchesRef.current = suggestionBatches;
  }, [suggestionBatches]);

  useEffect(() => {
    return () => {
      window.clearInterval(flushTimerRef.current);
      mediaRecorderRef.current?.stop();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  function updateSetting(key, value) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function upsertSummaryMessage(content) {
    const summaryId = summaryMessageIdRef.current || createId("chat");
    summaryMessageIdRef.current = summaryId;

    setChatMessages((current) => {
      const summaryMessage = {
        id: summaryId,
        role: "assistant",
        content,
        timestamp: createTimestamp(),
        source: "summary",
        title: "Session Summary",
      };

      const index = current.findIndex((message) => message.id === summaryId);
      if (index === -1) {
        return [summaryMessage, ...current];
      }

      return current.map((message) => (message.id === summaryId ? summaryMessage : message));
    });
  }

  async function maybeRefreshSessionSummary(transcript) {
    if (transcript.length < MIN_TRANSCRIPT_CHARS_FOR_SUGGESTIONS) {
      return;
    }

    const now = Date.now();
    if (summaryMessageIdRef.current && now - lastSummaryAtRef.current < SUMMARY_REFRESH_MS) {
      return;
    }

    const result = await requestChatAnswer({
      apiKey: settings.apiKey,
      transcriptChunks: transcript,
      messages: chatMessagesRef.current.filter((message) => message.source !== "summary"),
      prompt: "Provide the current running session summary for this conversation.",
      settings,
      mode: "session_summary",
    });

    lastSummaryAtRef.current = now;
    upsertSummaryMessage(result.answer);
  }

  async function streamAssistantReply({ userMessage, prompt, mode, loadingStatus, successStatus }) {
    const assistantId = createId("chat");
    setChatMessages((current) => [
      ...current,
      { id: assistantId, role: "assistant", content: "", timestamp: createTimestamp(), source: "stream" },
    ]);
    setStatus(loadingStatus);

    try {
      await streamChatAnswer({
        apiKey: settings.apiKey,
        transcriptChunks: transcriptChunksRef.current,
        messages: [...chatMessagesRef.current.filter((message) => message.source !== "summary"), userMessage],
        prompt,
        settings,
        mode,
        onChunk: (_chunk, fullText) => {
          setChatMessages((current) =>
            current.map((message) => (message.id === assistantId ? { ...message, content: fullText } : message)),
          );
        },
      });
      setStatus(successStatus);
    } catch (error) {
      setChatMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? { ...message, content: error.message || "Failed to generate response." }
            : message,
        ),
      );
      setStatus(error.message || "Failed to generate response.");
    }
  }

  async function syncRecorderData() {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== "recording" || typeof recorder.requestData !== "function") {
      return;
    }

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };

      recorder.addEventListener("dataavailable", finish, { once: true });
      recorder.requestData();
      window.setTimeout(finish, 250);
    });
  }

  async function transcribeCurrentAudio() {
    await syncRecorderData();
    const parts = audioPartsRef.current;
    audioPartsRef.current = [];
    if (!parts.length) {
      return null;
    }

    const chunkDurationMs = Math.max(0, Date.now() - (chunkStartedAtRef.current || Date.now()));
    chunkStartedAtRef.current = Date.now();
    if (chunkDurationMs < MIN_CLIP_DURATION_MS) {
      return null;
    }

    const audioBlob = new Blob(parts, { type: mimeTypeRef.current || "audio/webm" });
    if (!audioBlob.size) {
      return null;
    }

    setIsTranscribing(true);
    setStatus("Transcribing latest audio chunk...");

    const result = await requestTranscription({
      apiKey: settings.apiKey,
      audioBase64: await toBase64(audioBlob),
      mimeType: audioBlob.type || "audio/webm",
      filename: `segment-${Date.now()}.${fileExtensionForMimeType(audioBlob.type || "audio/webm")}`,
      durationMs: chunkDurationMs,
      settings,
    });

    const text = (result.text || "").trim();
    if (!text) {
      return null;
    }

    const transcriptChunk = {
      id: createId("chunk"),
      text,
      timestamp: createTimestamp(),
      createdAt: new Date().toISOString(),
    };

    setTranscriptChunks((current) => [...current, transcriptChunk]);
    return transcriptChunk;
  }

  async function refreshCycle(source) {
    if (isFlushingRef.current) {
      return;
    }

    isFlushingRef.current = true;
    setIsRefreshing(true);

    try {
      const transcriptChunk = await transcribeCurrentAudio();
      const nextTranscript = transcriptChunk
        ? [...transcriptChunksRef.current, transcriptChunk]
        : transcriptChunksRef.current;
      const recentTranscript = buildRecentTranscriptText(nextTranscript, settings.liveContextChunks);
      const transcriptFingerprint = createTranscriptFingerprint(recentTranscript);
      const latestBatch = suggestionBatchesRef.current[0];

      if (recentTranscript.trim().length < MIN_TRANSCRIPT_CHARS_FOR_SUGGESTIONS) {
        setStatus("Waiting for more transcript before generating suggestions.");
        return;
      }

      if (transcriptFingerprint && transcriptFingerprint === lastSuggestionFingerprintRef.current && latestBatch) {
        setSuggestionBatches((current) => [
          {
            id: createId("batch"),
            createdAt: new Date().toISOString(),
            label: createTimestamp(),
            source: "reused",
            mode: latestBatch.mode,
            summary: "Reused the previous batch because the recent transcript did not change enough.",
            suggestions: cloneSuggestionsForBatch(latestBatch.suggestions),
          },
          ...current,
        ]);
        await maybeRefreshSessionSummary(nextTranscript);
        setStatus("Reused previous suggestions because the latest context was effectively unchanged.");
        return;
      }

      setStatus(source === "manual" ? "Refreshing suggestions..." : "Auto-refreshing suggestions...");
      const result = await requestSuggestions({
        apiKey: settings.apiKey,
        transcriptChunks: nextTranscript,
        settings,
        lastSuggestions: flattenRecentSuggestions(suggestionBatchesRef.current, 3),
      });

      lastSuggestionFingerprintRef.current = transcriptFingerprint;
      setSuggestionBatches((current) => [
        {
          id: createId("batch"),
          createdAt: new Date().toISOString(),
          label: createTimestamp(),
          source,
          summary: result.summary,
          mode: result.mode,
          phase: result.phase,
          suggestions: result.suggestions.map((suggestion) => ({
            ...suggestion,
            id: createId("suggestion"),
          })),
        },
        ...current,
      ]);

      await maybeRefreshSessionSummary(nextTranscript);
      setStatus("Suggestions updated.");
    } finally {
      isFlushingRef.current = false;
      setIsRefreshing(false);
      setIsTranscribing(false);
    }
  }

  async function startRecording() {
    if (!settings.apiKey.trim()) {
      setSettingsOpen(true);
      setStatus("Add a Groq API key before starting the mic.");
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setStatus("This browser does not support microphone recording.");
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = preferredMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

    mediaStreamRef.current = stream;
    mediaRecorderRef.current = recorder;
    mimeTypeRef.current = recorder.mimeType || mimeType || "audio/webm";
    audioPartsRef.current = [];
    recordingStartedAtRef.current = Date.now();
    chunkStartedAtRef.current = Date.now();

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        audioPartsRef.current.push(event.data);
      }
    };

    recorder.start(1000);
    flushTimerRef.current = window.setInterval(() => {
      refreshCycle("timer").catch((error) => {
        isFlushingRef.current = false;
        setIsRefreshing(false);
        setIsTranscribing(false);
        setStatus(error.message || "Automatic refresh failed.");
      });
    }, settings.refreshIntervalMs);

    setIsRecording(true);
    setStatus("Recording started.");
  }

  async function stopRecording() {
    window.clearInterval(flushTimerRef.current);
    flushTimerRef.current = null;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          resolve();
        };

        mediaRecorderRef.current.addEventListener("dataavailable", finish, { once: true });
        mediaRecorderRef.current.stop();
        window.setTimeout(finish, 300);
      });
    }

    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaRecorderRef.current = null;
    mediaStreamRef.current = null;
    setIsRecording(false);

    const totalRecordingMs = Math.max(0, Date.now() - (recordingStartedAtRef.current || Date.now()));
    if (totalRecordingMs < MIN_CLIP_DURATION_MS) {
      audioPartsRef.current = [];
      setStatus("Recording stopped before enough audio was captured to transcribe.");
      return;
    }

    try {
      await refreshCycle("manual");
    } catch (error) {
      setStatus(error.message || "Failed to finalize transcript.");
    }
  }

  async function handleManualRefresh() {
    if (!settings.apiKey.trim()) {
      setSettingsOpen(true);
      setStatus("Add a Groq API key before refreshing.");
      return;
    }

    try {
      await refreshCycle("manual");
    } catch (error) {
      setStatus(error.message || "Refresh failed.");
    }
  }

  async function handleSuggestionClick(suggestion) {
    const userMessage = {
      id: createId("chat"),
      role: "user",
      content: suggestion.preview,
      timestamp: createTimestamp(),
      source: "suggestion",
      title: suggestion.title,
    };

    setChatMessages((current) => [...current, userMessage]);
    await streamAssistantReply({
      userMessage,
      mode: "suggestion_click",
      loadingStatus: "Streaming detailed answer...",
      successStatus: "Detailed answer added to chat.",
      prompt: `Clicked suggestion
Title: ${suggestion.title}
Type: ${suggestion.type}
Preview: ${suggestion.preview}
Reason: ${suggestion.reason}

Expand this into the most useful detailed answer for the user right now.`,
    });
  }

  async function handleQuestionSubmit(event) {
    event.preventDefault();
    const prompt = draftQuestion.trim();
    if (!prompt) {
      return;
    }

    const userMessage = {
      id: createId("chat"),
      role: "user",
      content: prompt,
      timestamp: createTimestamp(),
      source: "typed",
    };

    setChatMessages((current) => [...current, userMessage]);
    setDraftQuestion("");
    await streamAssistantReply({
      userMessage,
      prompt,
      mode: "chat",
      loadingStatus: "Streaming answer...",
      successStatus: "Question answered.",
    });
  }

  return (
    <div className="app-shell">
      <SettingsPanel
        isOpen={settingsOpen}
        settings={settings}
        onChange={updateSetting}
        onClose={() => setSettingsOpen(false)}
        onReset={() => setSettings(DEFAULT_SETTINGS)}
      />

      <header className="topbar">
        <div>
          <p className="eyebrow">Live Suggestion Copilot</p>
          <h1>Groq-only live transcript, suggestions, and chat</h1>
        </div>
        <div className="topbar-actions">
          <button className="ghost-button" onClick={() => setSettingsOpen(true)}>Settings</button>
          <button className="ghost-button" onClick={handleManualRefresh} disabled={isRefreshing || isTranscribing}>
            {isRefreshing || isTranscribing ? "Refreshing..." : "Refresh"}
          </button>
          <button className="ghost-button" onClick={() => exportSession({ transcriptChunks, suggestionBatches, chatMessages, settings })}>
            Export Session
          </button>
        </div>
      </header>

      <main className="workspace">
        <section className="column transcript-column">
          <div className="column-header">
            <div>
              <p className="column-label">Mic + transcript</p>
              <h2>Whisper Large V3 every ~{Math.round(settings.refreshIntervalMs / 1000)}s with a ~{Math.round(settings.liveContextWindowMs / 1000)}s suggestion window</h2>
            </div>
            <button
              className={isRecording ? "recording-button active" : "recording-button"}
              onClick={() => {
                if (isRecording) {
                  stopRecording().catch((error) => setStatus(error.message || "Mic stop failed."));
                  return;
                }

                startRecording().catch((error) => setStatus(error.message || "Mic start failed."));
              }}
            >
              {isRecording ? "Stop mic" : "Start mic"}
            </button>
          </div>

          <div className="status-row">
            <span className="status-pill">{settings.apiKey ? "Groq key loaded" : "Groq key required"}</span>
            <span className="status-pill">{settings.assistantModel}</span>
            <span className="status-pill">{settings.transcriptionModel}</span>
            {isRecording ? (
              <span className="status-pill listening-pill">
                <span className="listening-dot" aria-hidden="true" />
                Listening...
              </span>
            ) : null}
          </div>
          <p className="status-text">{status}</p>

          <div className="transcript-panel" ref={transcriptRef}>
            {transcriptChunks.length === 0 ? (
              <div className="empty-state">Start the mic, and each refresh cycle will transcribe the buffered audio into a new transcript chunk.</div>
            ) : (
              transcriptChunks.map((chunk) => (
                <article key={chunk.id} className="transcript-chunk">
                  <span>{chunk.timestamp}</span>
                  <p>{chunk.text}</p>
                </article>
              ))
            )}
          </div>
        </section>

        <section className="column suggestions-column">
          <div className="column-header">
            <div>
              <p className="column-label">Live suggestions</p>
              <h2>GPT-OSS 120B on recent context</h2>
            </div>
            <p className="meta-note">{suggestionBatches.length} batches</p>
          </div>

          <div className="suggestion-list">
            {suggestionBatches.length === 0 ? (
              <div className="empty-state">Each refresh produces a new batch of exactly 3 suggestions and keeps older batches below.</div>
            ) : (
              suggestionBatches.map((batch) => (
                <section key={batch.id} className="suggestion-batch">
                  <div className="batch-header">
                    <div>
                      <p>{batch.label}</p>
                      <h3>{batch.summary}</h3>
                    </div>
                    <span>
                      {batch.source === "timer" ? "Auto" : batch.source === "reused" ? "Reused" : "Manual"}
                      {batch.mode ? ` · ${batch.mode}` : ""}
                    </span>
                  </div>
                  {batch.suggestions.map((suggestion) => (
                    <button
                      key={suggestion.id}
                      className={`suggestion-card ${suggestionTypeClass(suggestion.type)}`}
                      onClick={() => handleSuggestionClick(suggestion)}
                    >
                      <div className="suggestion-topline">
                        <span className={`type-badge ${suggestionTypeClass(suggestion.type)}`}>{formatSuggestionType(suggestion.type)}</span>
                        <strong>{suggestion.title}</strong>
                      </div>
                      <p>{suggestion.preview}</p>
                      <div className="reason-block">
                        <span>Why this matters right now</span>
                        <p>{suggestion.reason}</p>
                      </div>
                    </button>
                  ))}
                </section>
              ))
            )}
          </div>
        </section>

        <section className="column chat-column">
          <div className="column-header">
            <div>
              <p className="column-label">Chat</p>
              <h2>Continuous detailed answer thread</h2>
            </div>
            <p className="meta-note">{chatMessages.length} messages</p>
          </div>

          <div className="chat-thread">
            {chatMessages.length === 0 ? (
              <div className="empty-state">Click a suggestion or ask a direct question. The transcript window and recent chat are sent with every request.</div>
            ) : (
              chatMessages.map((message) => (
                <article key={message.id} className={`chat-message ${message.role}`}>
                  <div className="chat-meta">
                    <strong>{message.source === "summary" ? "Session Summary" : message.role === "user" ? "You" : "Copilot"}</strong>
                    <span>{message.timestamp}</span>
                  </div>
                  <p>{message.content}</p>
                </article>
              ))
            )}
          </div>

          <form className="chat-form" onSubmit={handleQuestionSubmit}>
            <textarea value={draftQuestion} onChange={(event) => setDraftQuestion(event.target.value)} placeholder="Ask a direct question about what was just said..." rows={4} />
            <button className="send-button" type="submit">Send</button>
          </form>
        </section>
      </main>
    </div>
  );
}
