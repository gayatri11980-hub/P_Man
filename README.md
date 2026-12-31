<div align="center">

<img src="./docs/banner.svg" alt="CHOMP 3D Banner" width="100%" />

# CHOMP 3D

**A glossy, responsive 3D maze-chase arcade game built with React, Three.js, and full YouTube Playables SDK v1 integration.**

[![Play Live](https://img.shields.io/badge/Play%20Live-GitHub%20Pages-ffcf1f?style=for-the-badge&labelColor=111827)](https://gayatri11980-hub.github.io/P_Man/)
[![YouTube Playables SDK](https://img.shields.io/badge/YouTube%20Playables-SDK%20v1-ff0033?style=for-the-badge&logo=youtube&logoColor=white&labelColor=111827)](https://developers.google.com/youtube/gaming/playables)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=for-the-badge&logo=typescript&logoColor=white&labelColor=111827)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL%203D-3fc3d6?style=for-the-badge&logo=three.js&logoColor=white&labelColor=111827)](https://threejs.org/)
[![CSP Compliant](https://img.shields.io/badge/CSP-Playables%20Ready-22c55e?style=for-the-badge&labelColor=111827)](#content-security-policy-csp)

[Play Demo](https://gayatri11980-hub.github.io/P_Man/) · [SDK Integration](#youtube-playables-sdk-integration) · [Controls](#controls) · [Local Development](#local-development) · [Publish Guide](#publishing-to-youtube-playables)

</div>

---

## Overview

**Chomp 3D** drops you into a beveled neon-lit 3D maze with glossy arcade characters, dynamic camera framing, procedural Web Audio sound effects, multi-level progression, and an instant offline BFS **Maze Coach**.

It is engineered as a **zero-backend, self-contained static web bundle** (`./dist`) so the exact same build runs cleanly on:

- **YouTube Playables** (strict CSP, sandboxed iframe, Cloud Save, Ads, System Pause/Resume & Audio)
- **GitHub Pages** (`https://gayatri11980-hub.github.io/P_Man/`)
- **Desktop & Mobile Browsers** (portrait `9:16`, square `1:1`, landscape `16:9`, ultrawide `21:9+`)

---

## Highlights

| Feature | Details |
| :--- | :--- |
| **Glossy 3D Graphics** | ACES Filmic tone mapping, GPU-instanced rounded walls (single draw call), clearcoat characters, glowing pellets, pulsing power orbs, and contact shadows |
| **Responsive Viewport** | Dynamic camera framing across `9:32`, `9:21`, `9:16`, `3:4`, `1:1`, `4:3`, `16:9`, `21:9`, and `32:9` with no orientation locks |
| **Procedural Web Audio** | Synthesized arcade SFX (pellet chomp, power orb, ghost capture, life loss, stage clear, game over) with zero external audio downloads |
| **Multi-Level Progression** | Escalating ghost speeds, stage clear bonuses, difficulty selection (`Easy` / `Normal` / `Hard`), and shield-blink invulnerability on respawn |
| **Offline Maze Coach** | Instant client-side BFS pathfinding coach recommending safe routes, power orbs, and ghost chases — zero network calls or API keys |
| **9-Language Localization** | Driven strictly by `ytgame.system.getLanguage()` (`en`, `es`, `pt`, `fr`, `de`, `hi`, `ja`, `ko`, `zh`) |

---

## Controls

| Action | Desktop | Mobile / Touch |
| :--- | :--- | :--- |
| **Move** | `Arrow Keys` or `W A S D` | Swipe anywhere or tap the on-screen D-Pad |
| **Pause / Resume** | `P` or `Esc` (never calls `preventDefault()` on `Esc`) | Pause button in top bar |
| **Open Maze Coach** | Click **Coach** | Tap **Coach** |
| **Close Modal** | `Esc` or **Back to game** | Tap **Back to game** |

---

## YouTube Playables SDK Integration

The official SDK script is loaded in root [`index.html`](./index.html) **strictly before any game code**:

```html
<script src="https://www.youtube.com/game_api/v1"></script>
```

TypeScript definitions from YouTube Playables are bundled in [`src/types/ytgame.d.ts`](./src/types/ytgame.d.ts), and all SDK interactions are centralized in [`src/game/playables.ts`](./src/game/playables.ts).

### Required Integrations

| API | Status | Implementation |
| :--- | :---: | :--- |
| `ytgame.game.firstFrameReady()` | ✅ | Called once on first animation frame when splash/loading paints, strictly before `gameReady()` |
| `ytgame.game.gameReady()` | ✅ | Called once only after `loadData()` resolves and the first 3D frame renders (loading overlay dismissed) |
| `ytgame.IN_PLAYABLES_ENV` | ✅ | Checked alongside `typeof ytgame !== "undefined"` to fork cloud-only storage & rewarded ad UI |
| `ytgame.system.isAudioEnabled()` | ✅ | Initializes procedural Web Audio state before any playback |
| `ytgame.system.onAudioEnabledChange()` | ✅ | Immediately suspends/resumes `AudioContext` when YouTube toggles mute |
| `ytgame.system.onPause()` | ✅ | Halts simulation, suspends audio, stops R3F `requestAnimationFrame` loop (`frameloop="never"`), and saves progress (does not rely on Page Visibility API) |
| `ytgame.system.onResume()` | ✅ | Resumes rendering loop and audio cleanly (respecting `isAudioEnabled()`) |
| `ytgame.game.loadData()` | ✅ | Awaited **before** any `saveData()` call; gracefully parses legacy numeric or corrupted JSON saves |
| `ytgame.game.saveData(data)` | ✅ | Validated well-formed UTF-16 JSON well below the 3 MiB limit; queues saves until `loadData()` completes and never writes language preferences to cloud save |

### Recommended & Monetization Integrations

| API | Status | Implementation |
| :--- | :---: | :--- |
| `ytgame.system.getLanguage()` | ✅ | Reads user BCP-47 locale exclusively from YouTube (no `navigator.language` fallback inside Playables) |
| `ytgame.engagement.sendScore({ value })` | ✅ | Sends non-negative safe integer high scores aligned 1:1 with the in-game **Best** counter |
| `ytgame.engagement.openYTContent()` | ✅ | Typed helper exposed in `playables.ts` for future content links (no hardcoded external links rendered) |
| `ytgame.health.logError()` / `logWarning()` | ✅ | Wired to global error/rejection handlers, React Error Boundary, WebGL context loss, and recoverable SDK errors |
| `ytgame.ads.requestInterstitialAd()` | ✅ | Triggered at natural breakpoints (Level Clear → Next Level and Game Over → Play Again) with audio suspension and full error fallback |
| `ytgame.ads.requestRewardedAd(rewardId)` | ✅ | Opt-in buttons shown in Playables environment using static, non-PII IDs: `"extra-life-continue"` (Game Over) and `"power-surge-bonus"` (Level Clear) |

---

## Content Security Policy (CSP)

All assets, textures, audio, and game logic are bundled locally or generated procedurally with **zero external font, image, or API requests**. The only external script is `https://www.youtube.com/game_api/v1`.

Test locally in Chrome DevTools Overrides using YouTube's Playables CSP header:

```http
default-src 'none'; script-src 'report-sample' 'self' 'unsafe-eval' 'unsafe-inline' blob: https://www.youtube.com/game_api/v0 https://www.youtube.com/game_api/v0/ https://www.youtube.com/game_api/v1 https://www.youtube.com/game_api/v1/; object-src 'none'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data: https://fonts.googleapis.com https://fonts.gstatic.com; connect-src 'self' blob: data:; sandbox allow-pointer-lock allow-same-origin allow-scripts; base-uri 'self'; manifest-src 'self'; worker-src 'self' blob:
```

---

## Project Structure

```text
P_Man/
├── index.html                        # Root entry with YouTube Playables SDK loaded first
├── vite.config.ts                    # Static Vite build (base: "./") for Pages & Playables ZIP
├── docs/
│   └── banner.svg                    # Aesthetic README header artwork
├── public/
│   ├── favicon.ico
│   └── robots.txt
├── src/
│   ├── main.tsx                      # React root + global Playables health listeners
│   ├── styles.css                    # Responsive glassmorphic arcade styling
│   ├── types/
│   │   └── ytgame.d.ts               # Official YouTube Playables TypeScript definitions
│   ├── components/
│   │   └── GameErrorBoundary.tsx     # Error boundary reporting to ytgame.health.logError()
│   ├── game/
│   │   ├── Game.tsx                  # 3D Three.js maze game, HUD, ads & lifecycle wiring
│   │   ├── maze.ts                   # Maze layout, wraparound tunnels & world mapping
│   │   ├── playables.ts              # Complete YouTube Playables SDK v1 wrapper
│   │   ├── audio.ts                  # Procedural Web Audio arcade SFX synthesizer
│   │   ├── coach.ts                  # Instant offline BFS Maze Coach
│   │   └── i18n.ts                   # 9-language BCP-47 localization table
│   └── test/
│       ├── playables.test.ts         # SDK bridge unit tests
│       └── coach.test.ts             # Maze Coach BFS unit tests
└── .github/workflows/
    └── deploy-pages.yml              # Auto-test, build & deploy to GitHub Pages
```

---

## Local Development

```bash
# Install dependencies
npm install

# Run dev server
npm run dev

# Type-check & run unit tests
npm run typecheck
npm test

# Build production static bundle into dist/
npm run build

# Preview production bundle locally
npm run preview
```

---

## Publishing to YouTube Playables

1. Build the static bundle: `npm run build`.
2. Zip the **contents** of `dist/` (so `index.html` sits at the root of the archive).
3. Validate with the [YouTube Playables Test Suite](https://developers.google.com/youtube/gaming/playables/test_suite).
4. Once approved for portal access, upload and preview across desktop, mobile web, and YouTube mobile apps in the [Playables Developer Portal](https://www.youtube.com/playables_portal).

> **Note:** GitHub Pages auto-deploys from `main` via `.github/workflows/deploy-pages.yml`.

---

## Tech Stack

- **React 19** + **TypeScript 5.8**
- **Three.js** + **React Three Fiber** + **Drei**
- **Tailwind CSS v4** + **Vite 8**
- **Vitest** + **Testing Library**
- **Web Audio API** (zero audio assets)
