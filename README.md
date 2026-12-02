# VaniDesk

Enterprise IT voice triage and self-healing assistant with Hinglish barge-in detection, ambient noise awareness, confirmation gating before remediation, ITSM escalation fallback, and an immutable audit log.

## Structure
- `vanidesk-backend`: Express + TypeScript backend (`/api/session/turn`, `/api/session/confirm`) on `http://localhost:8080`.
- `vanidesk-frontend`: React + Vite + TypeScript split-pane console on `http://localhost:5173`.

## Setup
1. **Backend:** Add `GEMINI_API_KEY` to `vanidesk-backend/.env`, install dependencies (`npm install`), and run `npx tsx src/server.ts`.
2. **Frontend:** Install dependencies (`npm install`) and run `npm run dev`.
