# Live Suggestion Copilot

Live Suggestion Copilot is a real-time meeting assistant built for live conversation support, not post-meeting summarization.

It listens to microphone input, transcribes the conversation in rolling chunks, detects the current conversation mode, generates three structured live suggestions, and lets the user expand any suggestion into a speak-ready response inside a continuous chat thread.

## What the App Does

The interface is intentionally simple:

- Left column: live microphone capture and rolling transcript chunks
- Middle column: batches of 3 live suggestions with type labels, confidence, and speak-ready phrasing
- Right column: detailed chat answers for clicked suggestions or typed questions

This is optimized for a live setting where the user needs help in the next few seconds, not a long-form analysis after the meeting ends.

## Core Experience

1. Start the microphone.
2. The app records audio and transcribes it into timestamped chunks.
3. On each refresh cycle, the backend evaluates recent transcript context and generates exactly 3 suggestions.
4. Each suggestion includes:
   - a type
   - a concise preview
   - a speak-ready version
   - a reason
   - a confidence score
5. Clicking a suggestion expands it into a structured response the user can use immediately.
6. The full session can be exported as structured JSON for review.

## Why This Is Better Than Basic Transcript -> Prompt -> Output

The system is designed to avoid the most common weak pattern in live AI assistants: taking raw transcript text and asking the model for generic suggestions.

Instead, it adds product and prompt intelligence around the model call:

- Context-aware suggestion generation: the backend detects whether the recent conversation feels like a `question`, `decision`, `discussion`, or `general` mode and passes that into the prompt.
- Suggestion memory: the system sends recent suggestions back into the prompt so the model avoids repeating the same idea with light wording changes.
- Adaptive timing: the client skips suggestion generation when the transcript is too thin and reuses the last batch when context has not changed meaningfully.
- Structured suggestions: suggestions are not plain strings; they are labeled objects with `type`, `preview`, `speakReady`, `reason`, and `confidence`.
- Speak-ready output: every suggestion includes a line the user could actually say out loud in a live conversation.
- Controlled boldness: each batch is prompted to include one slightly more directional or opinionated suggestion, so the output does not feel uniformly safe.
- Structured click-through chat: clicking a suggestion expands it into a practical response with a usable speaking version instead of a generic paragraph.

## Architecture

### Frontend

- React + Vite
- `MediaRecorder` for live microphone capture
- Local state for transcript chunks, suggestion batches, chat history, and settings

### Backend

- Express server
- Groq OpenAI-compatible API integration
- Server-side prompt orchestration for:
  - transcription
  - live suggestions
  - expanded suggestion answers
  - typed chat answers

## Models

- Transcription: `whisper-large-v3`
- Live suggestions: `openai/gpt-oss-120b`
- Expanded suggestion answers: `openai/gpt-oss-120b`
- Typed chat answers: `openai/gpt-oss-120b`

The app does not ship an API key. The user provides their own Groq API key through the in-app settings panel.

## Prompting Strategy

Prompt defaults are defined in `src/defaultSettings.js`.

The prompting system uses different context windows depending on the job:

- Live suggestions use a short recent transcript window to stay timely.
- Expanded suggestion answers use a larger transcript window to give better grounding.
- Typed chat answers use transcript context plus recent chat history.

The suggestion prompt also explicitly requires:

- exactly 3 suggestions
- varied suggestion types
- one slightly bolder suggestion
- non-repetitive framing
- a confidence score
- a speak-ready version for each suggestion

The prompts are editable in the settings panel so behavior can be tuned without changing code.

## Confidence Scoring

Confidence is intentionally lightweight and visible.

The goal is not to pretend the system knows a mathematically correct probability. The goal is to make uncertainty legible and avoid the false precision of uniformly high confidence values. Fallback confidence is influenced by transcript clarity and length, then varied across the three suggestions so the UI feels more realistic and more honest.

## Export Format

Session export includes structured sections for:

- transcript
- suggestions
- chat
- non-secret settings snapshot

Each section includes timestamps so a reviewer can inspect how the assistant behaved over time rather than only seeing the latest UI state.

## Setup

1. Install dependencies with `npm install`
2. Start the app with `npm run dev`
3. Open the local app in the browser
4. Paste a Groq API key into Settings

`PORT` is optional and defaults to `8787`. See `.env.example`.

## Development Notes

- The refresh interval defaults to 30 seconds and also drives transcript chunking.
- Manual refresh first transcribes the currently buffered audio, then generates a fresh suggestion batch.
- Browser support depends on `MediaRecorder`; Chromium-based browsers are the safest target.
- The backend serves the production build when `dist/` exists, otherwise it redirects to the Vite dev server.

## Project Strengths

- Strong separation between transcription, suggestion generation, and answer expansion
- Product-oriented suggestion design instead of plain text completions
- Practical live-meeting usability through speak-ready phrasing
- Clear handling of repetition and weak-context cases
- Exportable structured session data for evaluation and debugging
