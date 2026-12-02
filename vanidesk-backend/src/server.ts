import express, { Request, Response } from "express";
import dotenv from "dotenv";
import { GoogleGenAI, Type, Schema } from "@google/genai";
import cors from "cors";
dotenv.config();

const app = express();
app.use(express.json({ limit: "25mb" }));
const allowedOrigins = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`CORS origin not allowed: ${origin}`));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Sample SOP knowledge base for grounded lookup
const SOP_RUNBOOKS = [
  {
    id: "SOP-OUTLOOK-04",
    title: "Outlook OST Cache & Sync Repair",
    symptoms: ["outlook won't sync", "outlook stuck", "mail sync issue"],
    safeReadOnlyCheck: "Check Outlook profile & OST file size",
    remediationActionId: "CLEAR_OUTLOOK_CACHE",
    remediationLabel: "Clear Outlook OST Cache & Flush DNS",
    requiresConfirmation: true,
  },
  {
    id: "SOP-LAPTOP-02",
    title: "High CPU / Slow Laptop Triage",
    symptoms: ["laptop slow", "system hang", "lagging"],
    safeReadOnlyCheck: "Inspect top CPU/memory processes",
    remediationActionId: "RESTART_TEMP_WORKER",
    remediationLabel: "Restart Stuck Background Service & Clean Temp Cache",
    requiresConfirmation: true,
  },
];

interface SessionState {
  sessionId: string;
  activePlan: {
    subIssues: string[];
    matchedSopIds: string[];
    proposedAction: {
      actionId: string;
      label: string;
      requiresConfirmation: boolean;
    } | null;
    validatedAfterBargeIn: boolean;
  };
  history: Array<{ role: "user" | "assistant"; text: string }>;
  auditLog: Array<{ timestamp: string; event: string; detail: unknown }>;
}

const sessions = new Map<string, SessionState>();

function getOrCreateSession(sessionId: string): SessionState {
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, {
      sessionId,
      activePlan: {
        subIssues: [],
        matchedSopIds: [],
        proposedAction: null,
        validatedAfterBargeIn: false,
      },
      history: [],
      auditLog: [],
    });
  }
  return sessions.get(sessionId)!;
}

const triageResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    detectedLanguageStyle: {
      type: Type.STRING,
      description: "e.g., English, Hindi, or code-switched Hinglish",
    },
    isBargeIn: {
      type: Type.BOOLEAN,
      description: "True if the user interrupted or changed instructions mid-flow",
    },
    backgroundNoiseLevel: {
      type: Type.STRING,
      enum: ["low", "moderate", "high"],
    },
    needsRevalidation: {
      type: Type.BOOLEAN,
      description:
        "True when background noise is moderate/high, barge-in occurred, or intent is ambiguous before state-changing execution",
    },
    subIssues: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    matchedSopIds: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    proposedAction: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        actionId: { type: Type.STRING },
        label: { type: Type.STRING },
        requiresConfirmation: { type: Type.BOOLEAN },
      },
    },
    spokenResponseHinglishOrEn: {
      type: Type.STRING,
      description:
        "Concise response matching the user's English/Hinglish style; asks for clear re-validation if noisy or interrupted",
    },
  },
  required: [
    "detectedLanguageStyle",
    "isBargeIn",
    "backgroundNoiseLevel",
    "needsRevalidation",
    "subIssues",
    "matchedSopIds",
    "spokenResponseHinglishOrEn",
  ],
};

app.post("/api/session/turn", async (req: Request, res: Response) => {
  try {
    const {
      sessionId = "default-session",
      transcript,
      audioBase64,
      mimeType = "audio/wav",
      clientNoiseHint = "moderate",
      midSentenceInterrupt = false,
    } = req.body;

    const session = getOrCreateSession(sessionId);

    const systemInstruction = `
You are VaniDesk, an enterprise IT voice triage & self-healing orchestrator.
Rules:
1. Understand English, Hindi, and code-switched Hinglish naturally.
2. If the user interrupts mid-sentence or changes scope (barge-in), discard unconfirmed prior state-changing actions and set isBargeIn=true.
3. If background noise is moderate/high or audio/intent could be misheard during a barge-in, set needsRevalidation=true and ask the user to confirm their exact updated request BEFORE proposing execution of any state-changing script or ITSM ticket.
4. Ground your SOP selection only in the provided SOP_RUNBOOKS.
Available SOPs: ${JSON.stringify(SOP_RUNBOOKS)}
Current session state: ${JSON.stringify(session.activePlan)}
Recent conversation: ${JSON.stringify(session.history.slice(-6))}
`;

    const contents: any[] = [];
    if (audioBase64) {
      contents.push({
        inlineData: {
          data: audioBase64,
          mimeType,
        },
      });
    }
    contents.push(
      `User turn (clientNoiseHint=${clientNoiseHint}, midSentenceInterrupt=${midSentenceInterrupt}): ${
        transcript || "[Audio input provided]"
      }`
    );

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: triageResponseSchema,
        temperature: 0.2,
      },
    });

    const parsed = JSON.parse(response.text || "{}");

    // Guardrail: never allow immediate execution without re-validation if barge-in or high/moderate noise occurred
    const forceRevalidation =
      Boolean(parsed.isBargeIn) ||
      Boolean(midSentenceInterrupt) ||
      parsed.backgroundNoiseLevel === "high" ||
      parsed.backgroundNoiseLevel === "moderate";

    const needsRevalidation = forceRevalidation
      ? true
      : Boolean(parsed.needsRevalidation);

    session.activePlan = {
      subIssues: parsed.subIssues || [],
      matchedSopIds: parsed.matchedSopIds || [],
      proposedAction: needsRevalidation ? null : parsed.proposedAction || null,
      validatedAfterBargeIn: !needsRevalidation,
    };

    session.history.push({
      role: "user",
      text: transcript || "[Voice Audio]",
    });
    session.history.push({
      role: "assistant",
      text: parsed.spokenResponseHinglishOrEn,
    });
    session.auditLog.push({
      timestamp: new Date().toISOString(),
      event: "TURN_EVALUATED",
      detail: { ...parsed, needsRevalidation },
    });

    res.json({
      sessionId,
      ...parsed,
      needsRevalidation,
      pendingCandidateAction: needsRevalidation ? parsed.proposedAction : null,
      auditLog: session.auditLog,
    });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ error: err.message || "Failed to process turn" });
  }
});

app.post("/api/session/confirm", async (req: Request, res: Response) => {
  const { sessionId = "default-session", revalidatedIntent, approved } = req.body;
  const session = getOrCreateSession(sessionId);

  if (!approved) {
    session.auditLog.push({
      timestamp: new Date().toISOString(),
      event: "ACTION_REJECTED_FALLBACK_ITSM",
      detail: { revalidatedIntent },
    });
    const ticketId = `INC-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    return res.json({
      status: "ESCALATED_TO_ITSM",
      ticketId,
      priority: "P2",
      auditLog: session.auditLog,
    });
  }

  // Require explicit re-validated intent before running a state-changing script
  if (!revalidatedIntent || String(revalidatedIntent).trim().length < 4) {
    return res.status(400).json({
      error:
        "Re-validation required: provide confirmed user intent under noise/barge-in before running remediation.",
    });
  }

  // Simulated sandboxed execution (replace with allow-listed Ansible/runner call)
  const executionResult = {
    actionId: req.body.actionId || "CLEAR_OUTLOOK_CACHE",
    revalidatedIntent,
    exitCode: 0,
    stdout: "Cleared stale OST cache and flushed DNS resolver cleanly.",
  };

  session.activePlan.validatedAfterBargeIn = true;
  session.auditLog.push({
    timestamp: new Date().toISOString(),
    event: "REMEDIATION_EXECUTED",
    detail: executionResult,
  });

  res.json({
    status: "RESOLVED",
    executionResult,
    auditLog: session.auditLog,
  });
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`VaniDesk backend listening on http://localhost:${PORT}`);
});