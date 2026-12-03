import React, { useEffect, useRef, useState } from "react";

const API_BASE = "http://localhost:8080";

export default function App() {
  const [sessionId] = useState(() => `session-${Date.now()}`);
  const [transcriptInput, setTranscriptInput] = useState("");
  const [livePreview, setLivePreview] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<
    Array<{ role: "user" | "assistant"; text: string }>
  >([]);

  const recognitionRef = useRef<any>(null);
  const latestTextRef = useRef("");
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, livePreview]);

  const speakAndThenListen = (text: string, shouldAutoListen: boolean) => {
    if (!("speechSynthesis" in window)) {
      if (shouldAutoListen) startListening();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "hi-IN";
    utterance.rate = 1.02;
    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => {
      setIsSpeaking(false);
      if (shouldAutoListen) {
        setTimeout(() => startListening(), 350);
      }
    };
    utterance.onerror = () => {
      setIsSpeaking(false);
      if (shouldAutoListen) startListening();
    };
    window.speechSynthesis.speak(utterance);
  };

  const sendTurn = async (spokenText: string) => {
    const cleanText = spokenText.trim();
    if (!cleanText) return;

    setError(null);
    setLoading(true);
    setLivePreview("");
    setTranscriptInput("");
    latestTextRef.current = "";

    setMessages((prev) => [...prev, { role: "user", text: cleanText }]);

    try {
      const res = await fetch(`${API_BASE}/api/session/turn`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          transcript: cleanText,
          clientNoiseHint: "moderate",
          midSentenceInterrupt: cleanText.toLowerCase().includes("ruko"),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Turn failed");

      const botText =
        data.spokenResponseHinglishOrEn ||
        (data.ticketId ? `Incident ${data.ticketId} raised.` : "Done.");

      setMessages((prev) => [...prev, { role: "assistant", text: botText }]);
      speakAndThenListen(botText, Boolean(data.autoListenNext));
    } catch (err: any) {
      setError(err.message || "Connection error");
    } finally {
      setLoading(false);
    }
  };

  const startListening = () => {
    const SpeechRecognition =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setError("Please use Google Chrome for voice input.");
      return;
    }

    try {
      window.speechSynthesis?.cancel();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {}
      }

      const recognition = new SpeechRecognition();
      recognition.lang = "en-IN";
      recognition.interimResults = true;
      recognition.continuous = false;

      latestTextRef.current = "";
      setLivePreview("");

      recognition.onstart = () => {
        setIsListening(true);
        setError(null);
      };

      recognition.onresult = (event: any) => {
        let finalText = "";
        let interimText = "";
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalText += piece + " ";
          } else {
            interimText += piece + " ";
          }
        }
        const combined = (finalText + interimText).trim();
        latestTextRef.current = combined;
        setLivePreview(combined);
        setTranscriptInput(combined);
      };

      recognition.onerror = (event: any) => {
        setIsListening(false);
        if (event.error === "not-allowed") {
          setError("Mic permission blocked! Chrome address bar se Microphone Allow karein.");
        } else if (event.error !== "no-speech") {
          setError(`Mic error: ${event.error}`);
        }
      };

      recognition.onend = () => {
        setIsListening(false);
        const toSend = (latestTextRef.current || transcriptInput || "").trim();
        setLivePreview("");
        latestTextRef.current = "";
        if (toSend) {
          sendTurn(toSend);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err: any) {
      setIsListening(false);
      setError(err.message || "Mic start failed");
    }
  };

  const stopListening = () => {
    try {
      recognitionRef.current?.stop();
    } catch {}
    setIsListening(false);
  };

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {}
      window.speechSynthesis?.cancel();
    };
  }, []);

  return (
    <div
      style={{
        fontFamily: "system-ui, sans-serif",
        background: "#0b1120",
        color: "#f8fafc",
        height: "100vh",
        display: "flex",
        justifyContent: "center",
        padding: 16,
        boxSizing: "border-box",
      }}
    >
      <style>{`
        @keyframes pulseDot {
          0% { transform: scale(0.9); opacity: 1; }
          50% { transform: scale(1.35); opacity: 0.45; }
          100% { transform: scale(0.9); opacity: 1; }
        }
      `}</style>

      <div
        style={{
          width: "100%",
          maxWidth: 720,
          display: "flex",
          flexDirection: "column",
          background: "#111827",
          border: isListening ? "1px solid #ef4444" : "1px solid #1f2937",
          borderRadius: 14,
          overflow: "hidden",
        }}
      >
        {/* Minimal Header with Recording Animation */}
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid #1f2937",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <strong>VaniDesk</strong>

          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            {isListening && (
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: "50%",
                  background: "#ef4444",
                  display: "inline-block",
                  animation: "pulseDot 1s infinite",
                }}
              />
            )}
            <span style={{ color: isListening ? "#f87171" : "#94a3b8" }}>
              {isListening
                ? "Recording Voice..."
                : isSpeaking
                ? "🔊 Agent Speaking..."
                : loading
                ? "⏳ Processing..."
                : "Online"}
            </span>
          </div>
        </div>

        {error && (
          <div
            style={{
              background: "#7f1d1d",
              color: "#fecaca",
              padding: "8px 14px",
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {/* Chat Messages */}
        <div
          style={{
            flex: 1,
            padding: 18,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {messages.length === 0 && !isListening && (
            <div style={{ color: "#64748b", textAlign: "center", marginTop: 60 }}>
              🎙 Mic dabakar bolein—jo aap bolenge woh saath-saath yahan dikhega aur chat mein jayega.
            </div>
          )}

          {messages.map((m, i) => (
            <div
              key={i}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                background: m.role === "user" ? "#2563eb" : "#1f2937",
                color: "#f8fafc",
                padding: "10px 14px",
                borderRadius: 12,
                maxWidth: "80%",
                fontSize: 14,
                lineHeight: 1.45,
              }}
            >
              {m.text}
            </div>
          ))}

          {/* Live Recording Bubble (Shows live what is being captured) */}
          {isListening && (
            <div
              style={{
                alignSelf: "flex-end",
                background: "#1e3a8a",
                border: "1px dashed #60a5fa",
                color: "#e0f2fe",
                padding: "10px 14px",
                borderRadius: 12,
                maxWidth: "80%",
                fontSize: 14,
              }}
            >
              <div style={{ fontSize: 11, color: "#93c5fd", marginBottom: 4 }}>
                ● Live Recording:
              </div>
              {livePreview || "Sun raha hoon... boliye"}
            </div>
          )}

          <div ref={chatEndRef} />
        </div>

        {/* Bottom Input + Voice Button */}
        <div
          style={{
            padding: 12,
            borderTop: "1px solid #1f2937",
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <button
            onClick={isListening ? stopListening : startListening}
            disabled={loading || isSpeaking}
            title="Voice Input"
            style={{
              padding: "10px 14px",
              borderRadius: 10,
              border: "none",
              background: isListening ? "#dc2626" : "#2563eb",
              color: "#fff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            {isListening ? "⏹ Stop" : "🎙 Mic"}
          </button>

          <input
            value={transcriptInput}
            onChange={(e) => {
              setTranscriptInput(e.target.value);
              latestTextRef.current = e.target.value;
            }}
            onKeyDown={(e) => e.key === "Enter" && sendTurn(transcriptInput)}
            placeholder="Bolte hue yahan live text aayega ya type karein..."
            style={{
              flex: 1,
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid #374151",
              background: "#0f172a",
              color: "#f8fafc",
              outline: "none",
            }}
          />

          <button
            onClick={() => sendTurn(transcriptInput || livePreview)}
            disabled={loading || (!transcriptInput.trim() && !livePreview.trim())}
            style={{
              padding: "10px 16px",
              borderRadius: 10,
              border: "none",
              background: "#10b981",
              color: "#052e16",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}