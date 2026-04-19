export function SettingsPanel({ isOpen, settings, onChange, onClose, onReset }) {
  return (
    <aside className={isOpen ? "settings-panel open" : "settings-panel"}>
      <div className="settings-header">
        <div>
          <p className="column-label">Settings</p>
          <h2>Groq models, prompts, and context windows</h2>
        </div>
        <button className="ghost-button" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="settings-grid">
        <label>
          Groq API key
          <input
            type="password"
            value={settings.apiKey}
            onChange={(event) => onChange("apiKey", event.target.value)}
            placeholder="gsk_..."
          />
        </label>
        <label>
          Assistant model
          <input type="text" value={settings.assistantModel} readOnly />
        </label>
        <label>
          Meeting type
          <select value={settings.meetingType} onChange={(event) => onChange("meetingType", event.target.value)}>
            <option value="interview">Interview</option>
            <option value="sales_call">Sales call</option>
            <option value="lecture">Lecture</option>
            <option value="casual">Casual</option>
          </select>
        </label>
        <label>
          Transcription model
          <input type="text" value={settings.transcriptionModel} readOnly />
        </label>
        <label>
          Transcription language
          <input
            type="text"
            value={settings.transcriptionLanguage}
            onChange={(event) => onChange("transcriptionLanguage", event.target.value)}
          />
        </label>
        <label>
          Refresh interval (ms)
          <input
            type="number"
            value={settings.refreshIntervalMs}
            onChange={(event) => onChange("refreshIntervalMs", Number(event.target.value))}
          />
        </label>
        <label>
          Live context chunks
          <input
            type="number"
            value={settings.liveContextChunks}
            onChange={(event) => onChange("liveContextChunks", Number(event.target.value))}
          />
        </label>
        <label>
          Live context window (ms)
          <input
            type="number"
            value={settings.liveContextWindowMs}
            onChange={(event) => onChange("liveContextWindowMs", Number(event.target.value))}
          />
        </label>
        <label>
          Expanded answer context chunks
          <input
            type="number"
            value={settings.expandedAnswerContextChunks}
            onChange={(event) => onChange("expandedAnswerContextChunks", Number(event.target.value))}
          />
        </label>
        <label>
          Chat context chunks
          <input
            type="number"
            value={settings.chatContextChunks}
            onChange={(event) => onChange("chatContextChunks", Number(event.target.value))}
          />
        </label>
        <label>
          Chat history messages
          <input
            type="number"
            value={settings.chatHistoryMessages}
            onChange={(event) => onChange("chatHistoryMessages", Number(event.target.value))}
          />
        </label>
        <label>
          Live suggestion temperature
          <input
            type="number"
            step="0.05"
            value={settings.liveSuggestionTemperature}
            onChange={(event) => onChange("liveSuggestionTemperature", Number(event.target.value))}
          />
        </label>
        <label>
          Chat temperature
          <input
            type="number"
            step="0.05"
            value={settings.chatTemperature}
            onChange={(event) => onChange("chatTemperature", Number(event.target.value))}
          />
        </label>
      </div>

      <label className="settings-textarea">
        Transcription prompt
        <textarea
          rows={3}
          value={settings.transcriptionPrompt}
          onChange={(event) => onChange("transcriptionPrompt", event.target.value)}
        />
      </label>
      <label className="settings-textarea">
        Live suggestion prompt
        <textarea
          rows={10}
          value={settings.liveSuggestionPrompt}
          onChange={(event) => onChange("liveSuggestionPrompt", event.target.value)}
        />
      </label>
      <label className="settings-textarea">
        Expanded answer prompt
        <textarea
          rows={7}
          value={settings.expandedAnswerPrompt}
          onChange={(event) => onChange("expandedAnswerPrompt", event.target.value)}
        />
      </label>
      <label className="settings-textarea">
        Chat prompt
        <textarea rows={7} value={settings.chatPrompt} onChange={(event) => onChange("chatPrompt", event.target.value)} />
      </label>

      <div className="settings-footer">
        <button className="ghost-button" onClick={onReset}>
          Reset defaults
        </button>
      </div>
    </aside>
  );
}
