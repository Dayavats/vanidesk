import express, { Request, Response } from "express";
import dotenv from "dotenv";
import { GoogleGenAI, Type, Schema } from "@google/genai";
import cors from "cors";
import { exec } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

type RemediationActionId =
  | "RESTART_EDGE_CLEAR_CACHE"
  | "EMPTY_RECYCLE_BIN"
  | "CLEAN_TEMP_CACHE";

const SOP_RUNBOOKS = [
  {
    id: "SOP-EDGE-01",
    title: "Microsoft Edge Stuck / Cache Reset & Restart",
    symptoms: ["edge stuck", "edge hang", "edge slow", "edge browser", "browser stuck"],
    remediationActionId: "RESTART_EDGE_CLEAR_CACHE" as RemediationActionId,
    remediationLabel: "Clear Edge Cache & Restart Microsoft Edge",
  },
  {
    id: "SOP-BIN-01",
    title: "Recycle Bin Full / Cleanup",
    symptoms: ["recycle bin", "bin bhar", "bin full", "trash", "recycle"],
    remediationActionId: "EMPTY_RECYCLE_BIN" as RemediationActionId,
    remediationLabel: "Empty Windows Recycle Bin",
  },
  {
    id: "SOP-TEMP-01",
    title: "Temporary & Cache Clutter Cleanup",
    symptoms: ["temp files", "cache full", "temp clutter", "sluggish temp", "slow"],
    remediationActionId: "CLEAN_TEMP_CACHE" as RemediationActionId,
    remediationLabel: "Clean Temporary Cache Files (VaniDeskTempDemo)",
  },
];

type WorkflowStage =
  | "TRIAGE"
  | "AWAITING_FIX_CONFIRMATION"
  | "AWAITING_SATISFACTION"
  | "RESOLVED"
  | "ESCALATED_TO_ITSM";

interface SessionState {
  sessionId: string;
  stage: WorkflowStage;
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
      stage: "TRIAGE",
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
    detectedLanguageStyle: { type: Type.STRING },
    isBargeIn: { type: Type.BOOLEAN },
    backgroundNoiseLevel: { type: Type.STRING, enum: ["low", "moderate", "high"] },
    subIssues: { type: Type.ARRAY, items: { type: Type.STRING } },
    matchedSopIds: { type: Type.ARRAY, items: { type: Type.STRING } },
    proposedAction: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        actionId: { type: Type.STRING },
        label: { type: Type.STRING },
        requiresConfirmation: { type: Type.BOOLEAN },
      },
    },
    spokenResponseHinglishOrEn: { type: Type.STRING },
  },
  required: [
    "detectedLanguageStyle",
    "isBargeIn",
    "backgroundNoiseLevel",
    "subIssues",
    "matchedSopIds",
    "spokenResponseHinglishOrEn",
  ],
};

function inferActionFromText(text: string): {
  actionId: RemediationActionId;
  sopId: string;
  label: string;
  askPrompt: string;
} {
  const clean = text.toLowerCase();

  if (/\b(edge|msedge|browser|tab|stuck)\b/.test(clean)) {
    return {
      actionId: "RESTART_EDGE_CLEAR_CACHE",
      sopId: "SOP-EDGE-01",
      label: "Clear Edge Cache & Restart Microsoft Edge",
      askPrompt:
        "Lagta hai aapka Edge stuck ho raha hai. Kya main cache clear karke Edge restart kar doon?",
    };
  }

  if (/\b(recycle|bin|trash|redycle|biun|bhar)\b/.test(clean)) {
    return {
      actionId: "EMPTY_RECYCLE_BIN",
      sopId: "SOP-BIN-01",
      label: "Empty Windows Recycle Bin",
      askPrompt:
        "Lagta hai aapki Recycle Bin bhar gayi hai. Kya main ise clear kar doon?",
    };
  }

  return {
    actionId: "CLEAN_TEMP_CACHE",
    sopId: "SOP-TEMP-01",
    label: "Clean Temporary Cache Files (VaniDeskTempDemo)",
    askPrompt:
      "Temp cache issue detect hua hai. Kya main abhi cleanup fix run kar doon?",
  };
}

function runTempDemoCleanup(): Promise<{ exitCode: number; stdout: string }> {
  const demoTempDir = path.join(os.tmpdir(), "VaniDeskTempDemo");
  let beforeCount = 0;

  try {
    if (fs.existsSync(demoTempDir)) {
      beforeCount = fs
        .readdirSync(demoTempDir, { withFileTypes: true })
        .filter((entry) => entry.isFile()).length;
    }
  } catch {
    beforeCount = 0;
  }

  return new Promise((resolve) => {
    const command = `powershell -NoProfile -Command "Remove-Item -Recurse -Force -ErrorAction SilentlyContinue '${demoTempDir}'"`;
    exec(command, (error) => {
      const stillExists = fs.existsSync(demoTempDir);
      if (error || stillExists) {
        resolve({
          exitCode: 1,
          stdout: `Cleanup check completed for ${demoTempDir}. Remaining folder present: ${stillExists}.`,
        });
        return;
      }
      resolve({
        exitCode: 0,
        stdout: `Cleaned ${beforeCount} temporary demo file(s) and removed ${demoTempDir}.`,
      });
    });
  });
}

function runEdgeRestartAndClearCache(): Promise<{
  exitCode: number;
  stdout: string;
}> {
  const edgeCacheDir = path.join(
    os.homedir(),
    "AppData",
    "Local",
    "Microsoft",
    "Edge",
    "User Data",
    "Default",
    "Cache",
    "Cache_Data"
  );

  return new Promise((resolve) => {
    const psCmd = [
      `Stop-Process -Name "msedge" -Force -ErrorAction SilentlyContinue;`,
      `Start-Sleep -Milliseconds 600;`,
      `if (Test-Path '${edgeCacheDir}') { Remove-Item -Path '${edgeCacheDir}\\*' -Recurse -Force -ErrorAction SilentlyContinue };`,
      `Start-Process "msedge.exe" "https://www.bing.com"`,
    ].join(" ");

    exec(`powershell -NoProfile -Command "${psCmd}"`, (error) => {
      if (error) {
        resolve({
          exitCode: 1,
          stdout: `Edge restart check completed: ${error.message}`,
        });
        return;
      }
      resolve({
        exitCode: 0,
        stdout: "Cleared Edge cache and restarted Microsoft Edge cleanly.",
      });
    });
  });
}

function runEmptyRecycleBin(): Promise<{ exitCode: number; stdout: string }> {
  return new Promise((resolve) => {
    const psCmd = `Clear-RecycleBin -Force -ErrorAction SilentlyContinue`;
    exec(`powershell -NoProfile -Command "${psCmd}"`, (error) => {
      if (error) {
        resolve({
          exitCode: 1,
          stdout: `Recycle Bin clear check completed: ${error.message}`,
        });
        return;
      }
      resolve({
        exitCode: 0,
        stdout: "Recycle Bin emptied completely.",
      });
    });
  });
}

async function executeRemediationAction(actionId: string): Promise<{
  exitCode: number;
  stdout: string;
  doneMessage: string;
}> {
  if (actionId === "RESTART_EDGE_CLEAR_CACHE") {
    const res = await runEdgeRestartAndClearCache();
    return {
      ...res,
      doneMessage:
        "Edge cache clear karke restart kar diya hai. Kya aap satisfied hain, ya incident raise kar doon?",
    };
  }

  if (actionId === "EMPTY_RECYCLE_BIN") {
    const res = await runEmptyRecycleBin();
    return {
      ...res,
      doneMessage:
        "Recycle Bin clear kar di hai. Kya aap satisfied hain, ya incident raise kar doon?",
    };
  }

  const res = await runTempDemoCleanup();
  return {
    ...res,
    doneMessage:
      "Temp cache cleanup run kar diya hai. Kya aap satisfied hain, ya incident raise kar doon?",
  };
}

function detectVoiceDecision(text: string): "YES" | "NO" | "OTHER" {
  const clean = text.toLowerCase().trim();
  if (
    /\b(no|nahi|nhi|not happy|not satisfied|khush nahi|incident|ticket|escalate|reject|mat karo|erase)\b/.test(
      clean
    )
  ) {
    return "NO";
  }
  if (
    /\b(yes|haan|ha|hanji|kar do|kardo|fix|clear|restart|ok|okay|sure|satisfied|khush|theek|thik|done|go ahead)\b/.test(
      clean
    )
  ) {
    return "YES";
  }
  return "OTHER";
}

async function generateWithRetry(
  params: Parameters<typeof ai.models.generateContent>[0],
  retries = 2
) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err: any) {
      const msg = String(err?.message || "");
      const overloaded =
        msg.includes("503") ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("high demand");
      if (!overloaded || attempt === retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
  }
  throw new Error("Retry exhausted");
}

app.post("/api/session/turn", async (req: Request, res: Response) => {
  try {
    const {
      sessionId = "default-session",
      transcript = "",
      audioBase64,
      mimeType = "audio/wav",
      clientNoiseHint = "moderate",
      midSentenceInterrupt = false,
    } = req.body;

    const session = getOrCreateSession(sessionId);
    const userText = String(transcript || "").trim();

    if (userText) {
      session.history.push({ role: "user", text: userText });
    }

    // If user starts a brand-new issue while in a terminal state, reset cleanly
    if (
      (session.stage === "RESOLVED" || session.stage === "ESCALATED_TO_ITSM") &&
      userText &&
      detectVoiceDecision(userText) === "OTHER"
    ) {
      session.stage = "TRIAGE";
      session.activePlan.proposedAction = null;
    }

    if (session.stage === "AWAITING_FIX_CONFIRMATION" && userText) {
      const decision = detectVoiceDecision(userText);

      if (decision === "YES") {
        const chosenActionId =
          session.activePlan.proposedAction?.actionId ||
          inferActionFromText(session.history.map((h) => h.text).join(" ")).actionId;

        const actionRes = await executeRemediationAction(chosenActionId);
        const executionResult = {
          actionId: chosenActionId,
          revalidatedIntent: userText,
          exitCode: actionRes.exitCode,
          stdout: actionRes.stdout,
        };

        session.stage = "AWAITING_SATISFACTION";
        session.activePlan.validatedAfterBargeIn = true;
        session.auditLog.push({
          timestamp: new Date().toISOString(),
          event: "REMEDIATION_EXECUTED",
          detail: executionResult,
        });

        session.history.push({ role: "assistant", text: actionRes.doneMessage });

        return res.json({
          sessionId,
          stage: session.stage,
          status: "AWAITING_SATISFACTION",
          executionResult,
          spokenResponseHinglishOrEn: actionRes.doneMessage,
          autoListenNext: true,
          auditLog: session.auditLog,
        });
      }

      if (decision === "NO") {
        const ticketId = `INC-2026-${Math.floor(1000 + Math.random() * 9000)}`;
        session.stage = "ESCALATED_TO_ITSM";
        session.auditLog.push({
          timestamp: new Date().toISOString(),
          event: "ACTION_REJECTED_FALLBACK_ITSM",
          detail: { ticketId, reason: userText },
        });

        const reply = `Theek hai, auto-fix skip karke ITSM incident ${ticketId} raise kar diya hai.`;
        session.history.push({ role: "assistant", text: reply });

        return res.json({
          sessionId,
          stage: session.stage,
          status: "ESCALATED_TO_ITSM",
          ticketId,
          spokenResponseHinglishOrEn: reply,
          autoListenNext: false,
          auditLog: session.auditLog,
        });
      }
    }

    if (session.stage === "AWAITING_SATISFACTION" && userText) {
      const decision = detectVoiceDecision(userText);

      if (decision === "YES") {
        session.stage = "RESOLVED";
        session.auditLog.push({
          timestamp: new Date().toISOString(),
          event: "USER_CONFIRMED_SATISFACTION",
          detail: { feedback: userText },
        });

        const reply = "Badhiya! Aapka issue RESOLVED mark kar diya gaya hai.";
        session.history.push({ role: "assistant", text: reply });

        return res.json({
          sessionId,
          stage: session.stage,
          status: "RESOLVED",
          spokenResponseHinglishOrEn: reply,
          autoListenNext: false,
          auditLog: session.auditLog,
        });
      }

      if (decision === "NO") {
        const ticketId = `INC-2026-${Math.floor(1000 + Math.random() * 9000)}`;
        session.stage = "ESCALATED_TO_ITSM";
        session.auditLog.push({
          timestamp: new Date().toISOString(),
          event: "USER_DISSATISFIED_INCIDENT_RAISED",
          detail: { ticketId, feedback: userText },
        });

        const reply = `Samajh gaya, aap satisfied nahi hain. ITSM incident ${ticketId} raise kar diya hai.`;
        session.history.push({ role: "assistant", text: reply });

        return res.json({
          sessionId,
          stage: session.stage,
          status: "ESCALATED_TO_ITSM",
          ticketId,
          spokenResponseHinglishOrEn: reply,
          autoListenNext: false,
          auditLog: session.auditLog,
        });
      }
    }

    const inferred = inferActionFromText(userText);

    const systemInstruction = `
You are VaniDesk, an enterprise IT voice triage & self-healing orchestrator.
Rules:
1. Understand English, Hindi, and code-switched Hinglish naturally.
2. Keep spokenResponseHinglishOrEn concise (1-2 short sentences) so voice playback is fast.
3. Match the issue to SOP_RUNBOOKS:
  - RESTART_EDGE_CLEAR_CACHE (SOP-EDGE-01) when Edge/browser is stuck or slow.
  - EMPTY_RECYCLE_BIN (SOP-BIN-01) when Recycle Bin is full or needs clearing.
  - CLEAN_TEMP_CACHE (SOP-TEMP-01) for temp/cache/slow system issues.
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
        userText || "[Audio input provided]"
      }`
    );

    const response = await generateWithRetry({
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
    const chosenAction =
      parsed.proposedAction?.actionId &&
      ["RESTART_EDGE_CLEAR_CACHE", "EMPTY_RECYCLE_BIN", "CLEAN_TEMP_CACHE"].includes(
        parsed.proposedAction.actionId
      )
        ? parsed.proposedAction
        : {
            actionId: inferred.actionId,
            label: inferred.label,
            requiresConfirmation: true,
          };

    session.stage = "AWAITING_FIX_CONFIRMATION";
    session.activePlan = {
      subIssues: parsed.subIssues?.length ? parsed.subIssues : [inferred.label],
      matchedSopIds: parsed.matchedSopIds?.length
        ? parsed.matchedSopIds
        : [inferred.sopId],
      proposedAction: chosenAction,
      validatedAfterBargeIn: false,
    };

    const reply = parsed.spokenResponseHinglishOrEn || inferred.askPrompt;

    session.history.push({ role: "assistant", text: reply });
    session.auditLog.push({
      timestamp: new Date().toISOString(),
      event: "TURN_EVALUATED",
      detail: { ...parsed, stage: session.stage, chosenAction },
    });

    res.json({
      sessionId,
      stage: session.stage,
      status: "AWAITING_FIX_CONFIRMATION",
      ...parsed,
      proposedAction: chosenAction,
      spokenResponseHinglishOrEn: reply,
      autoListenNext: true,
      auditLog: session.auditLog,
    });
  } catch (err: any) {
    console.error("Turn error:", err);
    const inferred = inferActionFromText(String(req.body?.transcript || ""));
    const msg = String(err?.message || "");
    if (msg.includes("503") || msg.includes("UNAVAILABLE") || msg.includes("high demand")) {
      const session = getOrCreateSession(req.body?.sessionId || "default-session");
      session.stage = "AWAITING_FIX_CONFIRMATION";
      session.activePlan.proposedAction = {
        actionId: inferred.actionId,
        label: inferred.label,
        requiresConfirmation: true,
      };
      return res.json({
        sessionId: session.sessionId,
        stage: "AWAITING_FIX_CONFIRMATION",
        status: "AWAITING_FIX_CONFIRMATION",
        spokenResponseHinglishOrEn: inferred.askPrompt,
        autoListenNext: true,
      });
    }
    res.status(500).json({ error: err.message || "Failed to process turn" });
  }
});

app.post("/api/session/confirm", async (req: Request, res: Response) => {
  const {
    sessionId = "default-session",
    revalidatedIntent,
    approved,
    actionId,
  } = req.body;
  const session = getOrCreateSession(sessionId);

  if (!approved) {
    session.auditLog.push({
      timestamp: new Date().toISOString(),
      event: "ACTION_REJECTED_FALLBACK_ITSM",
      detail: { revalidatedIntent },
    });
    const ticketId = `INC-2026-${Math.floor(1000 + Math.random() * 9000)}`;
    session.stage = "ESCALATED_TO_ITSM";
    return res.json({
      status: "ESCALATED_TO_ITSM",
      stage: session.stage,
      ticketId,
      priority: "P2",
      spokenResponseHinglishOrEn: `Maine aapke liye ITSM incident ${ticketId} raise kar diya hai.`,
      auditLog: session.auditLog,
    });
  }

  if (!revalidatedIntent || String(revalidatedIntent).trim().length < 4) {
    return res.status(400).json({
      error:
        "Re-validation required: provide confirmed user intent under noise/barge-in before running remediation.",
    });
  }

  const resolvedActionId =
    actionId ||
    session.activePlan.proposedAction?.actionId ||
    "CLEAN_TEMP_CACHE";

  const actionRes = await executeRemediationAction(resolvedActionId);

  const executionResult = {
    actionId: resolvedActionId,
    revalidatedIntent,
    exitCode: actionRes.exitCode,
    stdout: actionRes.stdout,
  };

  session.stage = "AWAITING_SATISFACTION";
  session.activePlan.validatedAfterBargeIn = true;
  session.auditLog.push({
    timestamp: new Date().toISOString(),
    event: "REMEDIATION_EXECUTED",
    detail: executionResult,
  });

  res.json({
    status: actionRes.exitCode === 0 ? "AWAITING_SATISFACTION" : "FAILED",
    stage: session.stage,
    executionResult,
    spokenResponseHinglishOrEn: actionRes.doneMessage,
    autoListenNext: true,
    auditLog: session.auditLog,
  });
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`VaniDesk backend listening on http://localhost:${PORT}`);
});