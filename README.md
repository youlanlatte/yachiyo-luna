# Yachiyo Luna

**[26.12.18 Update 1 · 简体中文 / English / 日本語 · Screenshots](RELEASE-26.12.18-update.1.md)** · [Windows x64](https://github.com/youlanlatte/yachiyo-luna/releases/tag/v26.12.18-update.1)

![Yachiyo Luna cover](assets/readme-cover.png)

AI Native runtime for an **Agentic desktop pet**, with a **controllable ReAct loop**.

## Quick Commands

### Desktop Agent

Open **Agent** from chat, Config v2, or Usage. Enable only the working directories and planner origins you want to use. Review the plan and approve each filesystem change from its preview. In chat, use `/agent <goal>` with one authorized directory, or `/agent <absolute directory> | <goal>` to choose a directory. [Agent architecture](docs/modules/agent/architecture.md)

Open **Config v2 → Agent Ecosystem** to configure trusted local MCP stdio servers and manage skills, plugins, and workflow templates. Select tools per task. Each MCP call requires a separate approval. [MCP security](docs/modules/ecosystem/security.md)

### Companion memory

Open Config v2 → **Memory** to enable local memory. Say “Remember: I prefer concise answers” to create a reviewable candidate. Model recall requires a separate opt-in for the destination origin. [Memory architecture](docs/modules/memory/architecture.md)

### Desktop input and avatar actions

Config v2 → **自主行为** can enable temporary character moods, Runtime reactions, and idle animations. The controls are off by default. Use the loaded model's resource names in the behavior mapping. [Autonomous behavior architecture](docs/modules/desktop-live2d/autonomous-behavior.md)

Hold **Alt+V** in desktop chat to transcribe speech. Review the draft and send it, or enable automatic sending in Config v2 → ASR.

Enable **Live2D 控制** in Config v2, then try `/live2d 给我打个招呼`. The assistant discovers motions and expressions from the loaded model. Autonomous actions are optional. Voice output has been retired. [Configuration reference](docs/modules/desktop-live2d/desktop-live2d-config-reference.md)

---

## Introduction video available at:
🎬 Demo Video: <https://www.bilibili.com/video/BV1brPkzFEr4/>


🇨🇳 [中文说明](./README.zh.md)



---

## What this project is

`Yachiyo Luna` is an AI runtime and desktop shell designed for production-like agent execution:

- bounded turn loop (ReAct: Reason -> Act -> Observe)
- explicit tool-calling and memory operations
- session isolation and file-backed persistence
- desktop-first interaction (Live2D + streaming bubble)

This is **not** a wrapper around OpenClaw or generic orchestration frameworks.

---

## Quick Start

```bash
npm install
npm run dev
```

Configure provider at `~/yachiyo/config/providers.yaml`:

- `active_provider`
- `providers.<name>.base_url`
- `providers.<name>.model`
- `providers.<name>.api_key` or `api_key_env`

Provider setup:

- `docs/PROVIDER_CONFIGURATION_GUIDE.md`


Health check:

```bash
curl http://localhost:3000/health
```

Web UI:

- Chat: `http://localhost:3000/`
- Provider config: `http://localhost:3000/config.html`

Desktop (Live2D):

```bash
npm run live2d:import
npm run desktop:up
npm run desktop:smoke
```

---

## Windows Installer (EXE)

Build the Windows installer:

```bash
npm run desktop:dist:win
```

Installer output:

- `dist/Yachiyo Luna-Setup-<version>-x64.exe`

Install behavior:

- one-click installer with selectable install directory
- backend + Electron desktop start together from the installed app
- desktop entry defaults to `apps/desktop-live2d/main/electronMain.js`

---

## First-Run Onboarding

Startup routing is now:

1. App launches Desktop Live2D first.
2. Gateway health is checked (`/health`).
3. If `llm.has_api_key` is `false`, onboarding opens automatically.
4. After onboarding saves provider config, onboarding closes and Live2D is shown.

Onboarding covers:

- LLM provider setup
- persona and skill preferences

---

## Core Features

- **Controllable runtime loop** with hard step boundaries
- **JSON-RPC + queue ingress** (`runtime.run`) decoupled from execution
- **EventBus tool dispatch** (`tool.call.requested` -> `tool.call.result`)
- **Streaming message pipeline** (`runtime.start/event/final` pushed to Web/Electron in real time)
- **Model-callable Live2D controls** with real renderer acknowledgements and per-turn limits
- **Session persistence** (messages/events/runs)
- **Long-term memory tools** (`memory_write`, `memory_search`)
- **Desktop rich rendering** (Markdown/LaTeX/Mermaid, streaming bubbles)
- **Multimodal image input** with persisted previews
- **Provider hot config** via YAML + Web UI

Docs:

- Architecture: `docs/ARCHITECTURE.md`
- Testing: `docs/TESTING.md`
- Runtime usage cases: `docs/RUNTIME_FEATURE_USAGE_CASES.md`
- Provider configuration guide: `docs/PROVIDER_CONFIGURATION_GUIDE.md`

---

## Why not OpenClaw?

OpenClaw is strong as a multi-channel gateway/orchestration layer.
`Yachiyo Luna` optimizes a different axis: **runtime controllability**.

| Dimension | OpenClaw (typical strength) | Yachiyo Luna focus |
|---|---|---|
| Primary goal | Multi-channel gateway + orchestration | Deterministic runtime core + desktop agent |
| Execution model | Flexible orchestration | Bounded ReAct cycle with explicit step control |
| Tool path | Highly extensible | EventBus-decoupled + runtime-auditable |
| Session behavior | General-purpose | Strong session isolation + explicit memory tools |
| Product posture | Gateway platform | Native runtime engine |

If your goal is to rapidly expand boundaries and route LLM capabilities like a power strip across many chat platforms and third-party APIs, choose OpenClaw.
If your goal is to build a complex, client-heavy desktop agent (such as a Live2D assistant), where the LLM must safely drive local asynchronous tasks with strict recovery boundaries, auditable lifecycle, and deterministic behavior, choose Yachiyo Luna.

---

## Debuggability (first-class)

The runtime exposes a full-chain debug lane via **SSE**:

- subscribe: `GET /api/debug/events` (or `/debug/stream`)
- emit custom debug events: `POST /api/debug/emit`
- toggle debug mode: `PUT /api/debug/mode`

With topic filters, you can trace one request end-to-end:

`web/electron -> gateway ws -> queue -> worker -> loop -> dispatch -> executor -> ws outbound`

Reference:

- `docs/AGENT_SSE_DEBUG_TOOLCHAIN_GUIDE.md`
- `docs/DEBUG_CHAIN_FLOW_GUIDE.md`

---

## Engineering Workflow

Parallel development and integration are handled with branch/worktree discipline and documented merge strategy.

- Branch/worktree collaboration: `docs/BRANCH_COLLABORATION_SPEC.md`
- Merge strategy: `docs/MERGE_STRATEGY.md`
- SSE logger MVP plan: `docs/SSE_EXPRESS_LOGGER_MVP_PLAN.md`

---

## Development Environment

- Primary development machine: **MacBook Air M4 (macOS)**
- Current status: **Windows installer flow is available and validated for desktop + onboarding**

---

## Testing

```bash
npm test
npm run test:ci
```

CI runs on GitHub Actions (`.github/workflows/ci.yml`).

---

## Repo Layout

- `apps/gateway`: HTTP/WebSocket ingress + debug endpoints
- `apps/runtime`: queue worker, loop, dispatcher, tooling, memory/session
- `apps/desktop`: desktop shell (Electron + Live2D)
- `docs/`: architecture/plans/debug/testing
- `config/`: providers/tools/skills/live2d presets

---

## Contributors

- [sdyzjx](https://github.com/sdyzjx) — Creator & Maintainer
- [wkf16](https://github.com/wkf16) — Maintainer

---

## TODO (Near-term)

> Source: GitHub open issues + `PROGRESS_TODO.md` snapshot.

### Open Issues

- [ ] #57 Feature: Integrate macOS Accelerometer
- [x] #49 fix(tts): Japanese proper noun pronunciation for "八千代"
- [ ] #46 feat(security/ux): Project Dev Mode + visual file-edit permission negotiation
- [ ] #35 feat(architecture): unified Heartbeat mechanism
- [ ] #31 feat(ai-native): session-level dynamic permission model + admin session
- [ ] #25 feat(agent): add git repository management capability
- [ ] #23 [Bug] WebUI nickname update not reflected by LLM

### Recent Progress

- [x] Desktop Live2D Phase A replan baseline
- [x] Phase B chat panel UI
- [x] Phase C RPC forwarding
- [x] Phase D model-control tool-calling exposure
- [x] Phase F session sync + chat panel interaction polish
- [ ] Phase E stabilization and release hardening (REVIEW)
- [x] Microphone input and ASR with confirmation before sending
- [x] Expose Live2D motion/control as model-callable tools
- [ ] Telegram / NapCat adapters
- [ ] WebUI privileged fixed-session control dialog
