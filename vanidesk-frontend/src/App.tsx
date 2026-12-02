import { useState, useRef } from "react";

interface TurnResponse {
  sessionId: string;
  detectedLanguageStyle: string;
  isBargeIn: boolean;
  backgroundNoiseLevel: "low" | "moderate" | "high";
  needsRevalidation: boolean;
  subIssues: string[];
  matchedSopIds: string[];
  spokenResponseHinglishOrEn: string;
  proposedAction: {
    actionId: string;
    label: string;
    requiresConfirmation: boolean;
  } | null;
  pendingCandidateAction: {
    actionId: string;
    label: string;
    requiresConfirmation: boolean;
  } | null;
  auditLog: Array<{ timestamp: string; event: string; detail: unknown }>;
}

const API_BASE = "http://localhost:8080";

export default function App() {
  const [sessionId] = useState(() => `demo-${Math.floor(100 + Math.random() * 900)}`);
  const [transcript, setTranscript] = useState(
    "Ruko ruko, laptop slow nahi, bas Outlook sync nahi ho raha aur bahar bohot shor hai"
  );
  const [noiseLevel, setNoiseLevel] = useState<"low" | "moderate" | "high">("high");
  const [midSentenceInterrupt, setMidSentenceInterrupt] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [loading, setLoading] = useState(false);

  const [messages, setMessages] = useState<Array<{ role: "user" | "assistant"; text: string }>>([
    {
      role: "assistant",
      text: "Namaste! Main VaniDesk hoon. Apni IT issue Hindi, English, ya Hinglish mein bataiye.",
    },
  ]);
  const [latestTurn, setLatestTurn] = useState<TurnResponse | null>(null);
  const [revalidatedIntent, setRevalidatedIntent] = useState(
    "Only fix Outlook sync issue, do not check slow laptop"
  );
  const [confirmOutcome, setConfirmOutcome] = useState<any>(null);
  const [auditLog, setAuditLog] = useState<Array<{ timestamp: string; event: string; detail: unknown }>>([]);

  const recognitionRef = useRef<any>(null);

  const speakText = (text: string) => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "hi-IN";
    utterance.rate = 1.02;
    window.speechSynthesis.speak(utterance);
  };

  const toggleMic = () => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert("Web Speech API is not supported in this browser. Type or use the preset buttons.");
      return;
    }

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    // Barge-in: cancel ongoing assistant TTS immediately when user starts speaking
    window.speechSynthesis?.cancel();

    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.interimResults = true;
    recognition.continuous = false;

    recognition.onstart = () => setIsListening(true);
    recognition.onresult = (event: any) => {
      const text = Array.from(event.results)
        .map((r: any) => r[0].transcript)
        .join("");
      setTranscript(text);
    };
    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);

    recognitionRef.current = recognition;
    recognition.start();
  };

  const sendTurn = async (overrideText?: string, overrideInterrupt?: boolean, overrideNoise?: "low" | "moderate" | "high") => {
    const textToSend = (overrideText ?? transcript).trim();
    if (!textToSend) return;

    const interruptFlag = overrideInterrupt ?? midSentenceInterrupt;
    const noiseFlag = overrideNoise ?? noiseLevel;

    setLoading(true);
    setConfirmOutcome(null);
    setMessages((prev) => [...prev, { role: "user", text: textToSend }]);

    try {
      const res = await fetch(`${API_BASE}/api/session/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          transcript: textToSend,
          clientNoiseHint: noiseFlag,
          midSentenceInterrupt: interruptFlag,
        }),
      });
      const data: TurnResponse = await res.json();
      if (!res.ok) throw new Error((data as any).error || "Turn failed");

      setLatestTurn(data);
      setAuditLog(data.auditLog || []);
      setMessages((prev) => [...prev, { role: "assistant", text: data.spokenResponseHinglishOrEn }]);
      if (data.subIssues?.length) {
        setRevalidatedIntent(`Confirmed: ${data.subIssues.join(", ")}`);
      }
      speakText(data.spokenResponseHinglishOrEn);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: `Error: ${err.message}` },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirm = async (approved: boolean) => {
    setLoading(true);
    try {
      const actionId =
        latestTurn?.pendingCandidateAction?.actionId ||
        latestTurn?.proposedAction?.actionId ||
        "CLEAR_OUTLOOK_CACHE";

      const res = await fetch(`${API_BASE}/api/session/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          approved,
          actionId,
          revalidatedIntent,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Confirmation failed");

      setConfirmOutcome(data);
      setAuditLog(data.auditLog || []);
      const reply = approved
        ? `Done! ${data.executionResult?.stdout || "Remediation executed cleanly."}`
        : `Escalated to ITSM (${data.ticketId}, Priority ${data.priority}).`;
      setMessages((prev) => [...prev, { role: "assistant", text: reply }]);
      speakText(reply);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">VaniDesk — Enterprise IT Voice Triage & Self-Healing</h1>
          <span className="app-subtitle">Bilingual Hinglish Barge-In • Noise-Aware Re-Validation • Grounded SOP Execution</span>
        </div>
        <div className="session-badge">
          Session: <strong>{sessionId}</strong>
        </div>
      </header>

      <div className="workspace-grid">
        {/* LEFT PANE: Voice & Hinglish Conversation */}
        <section className="workspace-panel" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <h2 style={{ fontSize: "16px", marginTop: 0, color: "#f8fafc" }}>1. Bilingual Voice & Barge-In Console</h2>

            {/* Quick Demo Presets */}
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "12px" }}>
              <button
                onClick={() => {
                  const t = "Mera laptop bohot slow chal raha hai subah se";
                  setTranscript(t);
                  setNoiseLevel("low");
                  setMidSentenceInterrupt(false);
                  sendTurn(t, false, "low");
                }}
                style={{ background: "#1e293b", color: "#cbd5e1", border: "1px solid #334155", padding: "6px 10px", borderRadius: "6px", cursor: "pointer", fontSize: "12px" }}
              >
                Turn 1: Initial Issue (Low Noise)
              </button>
              <button
                onClick={() => {
                  const t = "Ruko ruko, laptop slow nahi, bas Outlook sync nahi ho raha aur bahar bohot shor hai";
                  setTranscript(t);
                  setNoiseLevel("high");
                  setMidSentenceInterrupt(true);
                  sendTurn(t, true, "high");
                }}
                style={{ background: "#7c2d12", color: "#fed7aa", border: "1px solid #ea580c", padding: "6px 10px", borderRadius: "6px", cursor: "pointer", fontSize: "12px", fontWeight: 600 }}
              >
                Turn 2: Noisy Hinglish Barge-In ⚡
              </button>
            </div>

            {/* Chat Feed */}
            <div style={{ background: "#0f172a", borderRadius: "8px", padding: "12px", height: "280px", overflowY: "auto", marginBottom: "12px", border: "1px solid #1e293b" }}>
              {messages.map((m, i) => (
                <div key={i} style={{ marginBottom: "10px", textAlign: m.role === "user" ? "right" : "left" }}>
                  <span
                    style={{
                      display: "inline-block",
                      padding: "8px 12px",
                      borderRadius: "8px",
                      maxWidth: "85%",
                      fontSize: "14px",
                      background: m.role === "user" ? "#0284c7" : "#1e293b",
                      color: "#f8fafc",
                    }}
                  >
                    {m.text}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Controls */}
          <div>
            <div style={{ display: "flex", gap: "12px", alignItems: "center", marginBottom: "10px", fontSize: "13px" }}>
              <label>
                Ambient Noise:{" "}
                <select
                  value={noiseLevel}
                  onChange={(e) => setNoiseLevel(e.target.value as any)}
                  style={{ background: "#1e293b", color: "#f8fafc", border: "1px solid #334155", padding: "4px 8px", borderRadius: "4px" }}
                >
                  <option value="low">Low</option>
                  <option value="moderate">Moderate</option>
                  <option value="high">High (Cafeteria / Traffic)</option>
                </select>
              </label>

              <label style={{ display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={midSentenceInterrupt}
                  onChange={(e) => setMidSentenceInterrupt(e.target.checked)}
                />
                Mid-Sentence Barge-In
              </label>
            </div>

            <textarea
              rows={2}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="Speak or type in Hinglish / Hindi / English..."
              style={{ width: "100%", boxSizing: "border-box", background: "#0f172a", color: "#f8fafc", border: "1px solid #334155", borderRadius: "6px", padding: "8px", fontSize: "14px", marginBottom: "10px" }}
            />

            <div style={{ display: "flex", gap: "10px" }}>
              <button
                onClick={toggleMic}
                style={{ flex: 1, background: isListening ? "#dc2626" : "#334155", color: "#fff", border: "none", padding: "10px", borderRadius: "6px", cursor: "pointer", fontWeight: 600 }}
              >
                {isListening ? "⏹ Stop Mic (Barge-In)" : "🎙 Speak (en-IN / Hinglish)"}
              </button>
              <button
                onClick={() => sendTurn()}
                disabled={loading}
                style={{ flex: 1, background: "#0284c7", color: "#fff", border: "none", padding: "10px", borderRadius: "6px", cursor: "pointer", fontWeight: 600 }}
              >
                {loading ? "Analyzing..." : "Send Turn →"}
              </button>
            </div>
          </div>
        </section>

        {/* RIGHT PANE: SOP Grounding, Re-Validation Gate & Audit Log */}
        <section className="workspace-panel" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <h2 style={{ fontSize: "16px", margin: 0, color: "#f8fafc" }}>2. Orchestrator State, Safety Gate & Audit Trail</h2>

          {/* Telemetry Badges */}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ background: "#1e293b", padding: "4px 10px", borderRadius: "999px", fontSize: "12px" }}>
              Lang: <strong>{latestTurn?.detectedLanguageStyle || "—"}</strong>
            </span>
            <span style={{ background: latestTurn?.isBargeIn ? "#7c2d12" : "#1e293b", padding: "4px 10px", borderRadius: "999px", fontSize: "12px" }}>
              Barge-In: <strong>{latestTurn ? String(latestTurn.isBargeIn) : "—"}</strong>
            </span>
            <span style={{ background: latestTurn?.backgroundNoiseLevel === "high" ? "#7f1d1d" : "#1e293b", padding: "4px 10px", borderRadius: "999px", fontSize: "12px" }}>
              Noise: <strong>{latestTurn?.backgroundNoiseLevel || "—"}</strong>
            </span>
            <span style={{ background: "#064e3b", color: "#6ee7b7", padding: "4px 10px", borderRadius: "999px", fontSize: "12px" }}>
              SOP: <strong>{latestTurn?.matchedSopIds?.join(", ") || "None"}</strong>
            </span>
          </div>

          {/* Safety Re-Validation Gate */}
          <div style={{ background: "#0f172a", border: latestTurn?.needsRevalidation ? "1px solid #f59e0b" : "1px solid #1e293b", borderRadius: "8px", padding: "12px" }}>
            <div style={{ fontSize: "13px", fontWeight: 600, color: latestTurn?.needsRevalidation ? "#fbbf24" : "#94a3b8", marginBottom: "8px" }}>
              {latestTurn?.needsRevalidation
                ? "⚠️ Re-Validation Gate Active (Execution Blocked Until Confirmed)"
                : "Execution Confirmation Gate"}
            </div>

            <input
              type="text"
              value={revalidatedIntent}
              onChange={(e) => setRevalidatedIntent(e.target.value)}
              placeholder="Confirmed user intent..."
              style={{ width: "100%", boxSizing: "border-box", background: "#1e293b", color: "#f8fafc", border: "1px solid #334155", borderRadius: "6px", padding: "8px", fontSize: "13px", marginBottom: "10px" }}
            />

            <div style={{ display: "flex", gap: "10px" }}>
              <button
                onClick={() => handleConfirm(true)}
                disabled={loading}
                style={{ flex: 1, background: "#059669", color: "#fff", border: "none", padding: "9px", borderRadius: "6px", cursor: "pointer", fontWeight: 600, fontSize: "13px" }}
              >
                ✅ Confirm & Run Self-Heal
              </button>
              <button
                onClick={() => handleConfirm(false)}
                disabled={loading}
                style={{ flex: 1, background: "#b91c1c", color: "#fff", border: "none", padding: "9px", borderRadius: "6px", cursor: "pointer", fontWeight: 600, fontSize: "13px" }}
              >
                🎫 Reject & Escalate to ITSM
              </button>
            </div>
          </div>

          {/* Outcome Banner */}
          {confirmOutcome && (
            <div style={{ background: confirmOutcome.status === "RESOLVED" ? "#064e3b" : "#450a0a", border: "1px solid #334155", borderRadius: "8px", padding: "10px", fontSize: "13px" }}>
              <strong>Status: {confirmOutcome.status}</strong>
              {confirmOutcome.executionResult && (
                <div>Stdout: {confirmOutcome.executionResult.stdout} (Exit {confirmOutcome.executionResult.exitCode})</div>
              )}
              {confirmOutcome.ticketId && (
                <div>ITSM Ticket Created: <strong>{confirmOutcome.ticketId}</strong> ({confirmOutcome.priority})</div>
              )}
            </div>
          )}

          {/* Live Audit Log */}
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: "13px", fontWeight: 600, marginBottom: "6px", color: "#94a3b8" }}>Live Immutable Audit Log</div>
            <pre style={{ background: "#020617", color: "#38bdf8", padding: "10px", borderRadius: "8px", fontSize: "11px", height: "170px", overflowY: "auto", margin: 0, border: "1px solid #1e293b" }}>
              {auditLog.length ? JSON.stringify(auditLog, null, 2) : "// Audit events will appear here..."}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}