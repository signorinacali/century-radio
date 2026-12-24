# Update — December 2026 (PR #1–#15 Review & Squash-Merge)

All 15 open PRs (`#1` through `#15`) from `google-labs-stitch` were reviewed, integrated onto `main`, conflict-resolved, fixed, and verified locally before pushing.

## Key Findings & Fixes During Integration
- **CI workflow gap:** `.github/workflows/ci.yml` only runs `echo "Configure test & build steps for century-radio"`. Green GitHub checks on PRs do not currently execute `npm test`, `npm run check`, or `npm run build`.
- **Blob cache & TTS (`#2`, `#3`, `#4`, `#11`):**
  - Kept `#2`'s `assertSafeBlobKey` across all `blobCache.ts` helpers (including `getCachedAudioStream`, `hasCachedBlob`, and `setCachedAudio`).
  - Kept `#3`'s `BoundedLruCache` (entry + byte budgets) and direct Blob streaming. Dropped `#4`'s redundant `isValidCacheKey` / `setBoundedEntry` helpers and updated `tests/archiveAudioSecurity.test.ts` to test `assertSafeBlobKey` and `MEMORY_*_MAX_ENTRIES`.
  - Kept `#11`'s `listCachedAudioKeys` prefix listing, bounded parallel prewarm pool, and stream cancellation on cache hits.
- **Cron auth & ordering (`#1`, `#11`):**
  - Combined `#1`'s fail-closed constant-time `CRON_SECRET` Bearer verification with `#11`'s broadcast-first deadline reordering.
  - Split `#11`'s parallel prewarm/cron tests into `tests/ttsPrewarmParallel.test.ts`, mocked `$env/dynamic/private`, added `Authorization: Bearer` headers, and aligned mocks with `getCachedAudioStream`.
- **Archive audio & playback state (`#5`, `#8`, `#9`, `#13`, `#14`):**
  - Kept `#4`'s archive proxy security hardening alongside `#14`'s header-only timeout and client abort forwarding in `src/routes/api/archive-audio/+server.ts`.
  - Combined `#8`'s `isSignalLocked`, `#9`'s inline voice recovery banner, `#13`'s 1Hz quantized clocks and chronometer gating, and `#14`'s `kfoxLoading` / `kfoxError` / `kfoxStreamError` recovery flow.
  - Updated `formatAudioStatusLabel` in `src/lib/utils/formatters.ts` to accept `(power, audioState, isSignalLocked = true, stationMode?)` and aligned `tests/streamResilience.test.ts`.
- **UI controls & accessibility (`#7`, `#10`, `#12`, `#15`):**
  - Kept `#7`'s keyboard shortcut guards and persistent toggle, `#10`'s 24px targets and container-query Vernier dial reflow, `#12`'s extracted control components, and `#15`'s `PowerSwitch`, `SelectableButton`, and `ToggleButton` primitives.
  - Upgraded `PowerWarmupControl.svelte`, `StationPresetStrip.svelte`, and `VolumeControl.svelte` to use the `#15` primitives, removed the duplicate Speech Fallback checkbox from `StationPresetStrip.svelte`, and updated its active state to use `radio.isSignalLocked`.
  - Added missing `SelectableButton` import in `BraunLabSkin.svelte` and optional `ariaLabel` prop on `ToggleButton.svelte`.
- **Independent PRs merged cleanly:** `#5` (unused fields/getter), `#6` (shared `mediaWikiClient.ts`), `#7` (keyboard shortcut guards).
- **Untracked local folder left untouched:** `omarchy-plugin/`.

## Follow-Ups for Next Session
- Replace the placeholder step in `.github/workflows/ci.yml` with real `npm ci`, `npm run check`, `npm test -- --run`, and `npm run build` steps so PR checks catch integration issues automatically.
- Ensure `CRON_SECRET` is configured in Vercel production env (since `/api/cron/daily` now fails closed with HTTP 500 when unset).

---

# Century Radio — Architecture & Phase 1 Handoff

## 1. Project Goal
**Century Radio** is a Vercel-deployed web experience simulating an authentic 1920s vacuum-tube AM radio broadcast **"on this day in history, 100 years ago"** (`DD.MM.YYYY - 100 years`, e.g., `1926`, `1927`).

## 2. Agreed Architecture & Tech Stack
- **Frontend Framework**: **SvelteKit (Svelte 5 + TypeScript)** with `@sveltejs/adapter-vercel` (lightweight, zero VDOM overhead for 60fps Canvas/SVG rendering, built-in Vercel serverless routes).
- **Audio & Physics Isolation**: All Web Audio API nodes, `requestAnimationFrame` loops, and dial inertia physics live in pure TypeScript modules (`src/lib/audio/`, `src/lib/physics/`), decoupled from UI component reactivity.
- **Content & TTS Pipeline (Phases 2–3)**:
  - **Historical Ingestion**: Wikimedia "On This Day" API + Library of Congress Chronicling America API (with a static fallback JSON calendar).
  - **Script Generation**: Gemini (`@google/genai`, `gemini-2.5-flash`) with Structured Outputs (`responseSchema`) producing present-tense 1926 Mid-Atlantic radio scripts.
  - **Voice Synthesis**: **Deepgram Aura-2 TTS** (`DEEPGRAM_API_KEY` server-side only) outputting `linear16` WAV / high-bitrate MP3 cached in **Vercel Blob** via daily Vercel Cron.
  - **Music Sourcing**: Internet Archive **Great 78 Project** (`collection:georgeblood`, filtered `year <= targetYear`) via a pre-indexed catalog (`src/lib/data/music-catalog.json`).

## 3. Data Schema (`BroadcastDay` & `BroadcastSegment`)
- `BroadcastDay`: `schemaVersion`, `id` (`"1926-11-15"`), `stationCallsign` (`"WCRN-AM"`), `stationLocation`, `targetFrequencyKHz` (`710`), `totalDurationSec`, `segments[]`, `generatedAt`.
- `BroadcastSegment`: `id`, `order`, `type` (`'STATION_ID' | 'NEWS_BULLETIN' | 'MUSIC_INTERLUDE' | 'VINTAGE_AD' | 'WEATHER_REPORT' | 'TIME_SIGNAL'`), `title`, `scheduledOffsetSec`, `durationSec`, `moodTags`, `topicTags`, `scriptText`, `audio` (`sourceType`, `url`, `format`, `durationSec`), `sources[]`.

## 4. Web Audio API Signal Flow (Phase 1 Core)
- **Program Bus**: Spoken TTS / Sample Audio + Time Signal Pips -> **Carbon Mic / AM Bandpass** (`HPF 300Hz` -> `Peaking 1.2kHz +4dB` -> `LPF 3.5kHz` cascaded) -> **Wow & Flutter** (`DelayNode` 15ms modulated by `0.4Hz` + `5.5Hz` LFOs) -> **Tube Warmth** (`WaveShaperNode` asymmetric `tanh(kx + 0.15x^2)`, `oversample: 4x`).
- **Generative Bed**: `60Hz`/`120Hz` AC mains hum (`-40 dB`) + pre-computed looping vinyl/78rpm crackle & dust impulse buffer.
- **Interactive Tuning**: Looping white-noise static buffer crossfaded inversely with `signalStrength` (`0.0 -> 1.0`), plus a **heterodyne beat whistle** (`OscillatorNode`, `180Hz–4.2kHz`) that sweeps with `|currentKHz - targetKHz|` and drops to zero-beat at carrier lock.
- **Output Stage**: `DynamicsCompressorNode` (`-12dB` threshold, `4:1`) -> `AnalyserNode` (feeds Canvas oscilloscope & VU meter) -> `MasterWarmupGainNode` (2.5s tube warm-up ramp) -> `AudioContext.destination`.

## 5. UI/UX Decision: Dual Prototype (Option B + Option C)
The user requested building **both** UI/UX concepts side-by-side behind a live **Mode / View Switcher** so they can evaluate and decide:
1. **Option B — "The Braun / Teenage Engineering Lab"**: Matte cream enamel & anodized aluminum faceplate, Swiss grotesk typography, precision hairline vernier dial with inertia/detent physics, green phosphor oscilloscope, mechanical toggle switches.
2. **Option C — "The Broadcaster's Desk"**: Compact tactile receiver strip paired with a live **1926 AP Wire / Teletype Transcript** and newspaper clipping drawer displaying `scriptText` and clickable historical source citations in sync with playback.

## 6. Immediate Next Steps (Phase 1 Execution)
1. **Scaffold & Install Dependencies** (requires npm registry access):
   - Initialize SvelteKit + TypeScript + Tailwind CSS + `@sveltejs/adapter-vercel` in `/home/kaly/dev/century-radio`.
   - Install `vitest` for unit testing the audio state machine, tuning math, and schedule logic.
2. **Implement Phase 1 Modules**:
   - `src/lib/state/radioStore.ts`: Power FSM (`OFF` -> `WARMING_UP` -> `ON`), tuning state, schedule & date-offset state.
   - `src/lib/audio/dspGraph.ts`: Full Web Audio DSP chain, generative crackle/hum, heterodyne whistle, and `AnalyserNode` helpers.
   - `src/lib/physics/dialPhysics.ts`: Inertia/friction + magnetic carrier detent physics.
   - `src/lib/data/sampleBroadcast.ts`: Hardcoded `1926-11-15` sample `BroadcastDay` + synthesized/local test audio so Phase 1 works 100% offline.
   - Dual UI components (`BraunLabSkin.svelte` & `BroadcasterDeskSkin.svelte`) + live switcher, phosphor `<canvas>` oscilloscope, and damped analog VU meter.
3. **Verify**: Run typecheck, unit tests, and production build (`npm run build`).

---

# Update — November 2026 (TTS reliability + European expansion)

> Note: sections 2–3 above are partially outdated (script gen is DeepSeek-primary with
> Gemini fallback via `LLM_PRIMARY_PROVIDER`, not Gemini-only; stations are no longer
> WCRN-only). Current source of truth is `AGENTS.md` + the code.

## What was done

### TTS production outage — root causes & fixes (commits up to `5bd9509`)
The "voice never plays" bug had several stacked causes, all fixed and deployed:
1. **Vercel Blob store is PRIVATE**, but `blobCache.ts` wrote with `access: 'public'`
   (silently failing) and read via `head()`+plain `fetch` (403). Nothing ever persisted,
   so every cold serverless instance re-synthesized. Fixed: `access: 'private'` +
   `allowOverwrite: true` on writes; reads use SDK `get(key, { access: 'private', token })`
   consuming the stream via `new Response(result.stream)`. Blob errors are recorded in
   `lastBlobError` (Hobby retains no runtime logs); `/api/cron/daily?debug=1` exposes it.
2. **Cold-cache synthesis inside a 60s function** exceeded `maxDuration`. Fixed with a
   resumable cron pre-warm: `src/lib/server/tts/prewarm.ts` (`buildTtsCacheKey`,
   `resolveTtsAudio`, `listTtsRequestsForDay`, `prewarmBroadcastDayTts`,
   `prewarmTtsForStations`). `/api/tts` was refactored onto the shared resolver with
   identical statuses/headers. Cron runs pre-warm first (40s budget), skips days whose
   broadcast isn't cached (`reason: 'no_broadcast'`), then generates broadcasts with
   `allSettled`. Skips entirely (`no_blob_token`) when `BLOB_READ_WRITE_TOKEN` is unset.
3. **Deepgram latency from Vercel scales with chunk size** (354 chars ~5s, 838 ~18s,
   1581 >45s). Tuned: `MAX_CHUNK_CHARS = 1000` (pMap parallelism beats one giant request),
   per-chunk timeout 45s (never retried; only 429/5xx retry), 50s total synthesis
   deadline. Blob reads carry a 30s abort.
4. **Silent failures** now surfaced: failed fetch status logged in `dspGraph.playAudioUrl`,
   fallback warns in `radioStore`, and the UI shows a "⚠ Voice wire down — transcript"
   badge when `ttsStatus === 'fallback'`.

### European expansion (2LO London)
- New station **2LO London, 830 kHz / 361.4 m** (`StationId '2lo'`): dial preset
  (`bbc-2lo`), `STATION_META` (Savoy Hill studio, Queen's Hall relay, Postmaster General
  licensing), `radioStore` mapping, cron coverage, London-specific market (LSE/Baltic),
  weather (Met Office South Kensington), sports (FA Cup/Twickenham/Wimbledon) copy.
- **European history ingestion**: `src/lib/server/history/europeanSources.ts` pulls
  exact-day events/births/deaths from de/fr/nl Wikipedia day pages (CC BY-SA, attributed
  per fact), merged in `ingest.ts` at step 2b; fact cap raised 22 → 30 so they survive.
  Delpher SRU returned 0 records and Gallica is Cloudflare-403 from serverless egress —
  left as typed extension points (`delpher`/`europeana` providers), do not wire blindly.
- **6 PD European 78rpm tracks** (all 1926, IA Great 78 Project/georgeblood, MP3s
  verified): Jack Hylton, Arthur Pryor's Band, Coldstream Guards, RAF Band, Royal Choral
  Society, Royal Opera Orchestra. Tagged `region: 'eu'` in `music-catalog.json`;
  `pickTrackForBroadcast(..., preferredRegion)` prefers them for 2LO (region filter
  applied before category so it never falls back to US pressings).

### Operational notes
- Deploy = push to `main` (git integration, production alias `century-radio.vercel.app`).
  Vercel CLI is not on PATH; use the npx-cached binary:
  `export PATH="/home/kaly/.npm/_npx/69f9afb961c37556/node_modules/.bin:$PATH"`,
  scope `team_osR86Fo0BVwWTSGLi2aUvd1J`. Secrets are redacted in `vercel env pull` —
  don't rely on pulled values. `.env.local` must NOT contain real secrets when running
  `npm test` (vitest snapshots `$env/dynamic/private` at load).
- Cron: `vercel.json` schedules `/api/cron/daily` at `5 0 * * *`; it can 504 when a cold
  broadcast generation exceeds 60s — harmless, pre-warm progress already persisted in
  Blob; just re-invoke. Pre-warm is resumable and needs several runs to warm all
  3 stations × 2 days × 18 segments.
- `npm run check && npm test && npm run build` all green (40 tests) at `5bd9509`.

## Future plans / ideas
1. **Voxtral Mini TTS 3.0 for fr/de narration** (user-requested, later): add a second TTS
   provider module next to `deepgram.ts`; voice model per segment already supported, so
   it's a contained switch. Until then 2LO narrates in English (historically plausible —
   2LO ran English-language international programs).
2. **More European stations**: Berlin (~690 kHz), Daventry long-wave, Radio Toulouse,
   Prague, Warsaw — same `StationId` + `STATION_META` + dial preset pattern. A shortwave
   band preset (PCGG Hilversum went on air 1927) once the dial wants a second range.
3. **Delpher / Gallica / Europeana newspaper ingestion**: retry from a network without
   Cloudflare blocking; filter Europeana by PDM/CC0 rights labels; add per-source PD
   policy notes in `docs/`.
4. **More PD music**: expand `region: 'eu'` catalog (Odeon/Parlophone/Columbia Europe
   78s from IA PD-asserting collections only); keep per-track provenance.
5. **UX polish**: "voice wire down" badge could deep-link to a transcript panel; consider
   a `?debug=1`-gated diagnostics view. Consider removing the cron `ttsDetail` debug
   field or protecting the cron with `CRON_SECRET`.
6. **1927 rollover**: already supported via `yearOffset`/`computeCenturyDate`; verify
   content quality as dates move into 1927.

---

# Update — December 2026 (Playback controls, reliability, validation, and 1926 UI refresh)

## What was done

### 1. Playback controls, receiver reliability, and validation (commit `e4bd053`)
- **Audio controls (`src/lib/audio/dspGraph.ts`, `src/lib/state/radioStore.svelte.ts`, `src/lib/components/LiveConsolePanel.svelte`)**:
  - Added pause, resume, and clamped seek for both decoded TTS `AudioBuffer` narration and `HTMLAudioElement` 78rpm streams.
  - Added Mute toggle buttons in both skins plus keyboard shortcuts (`M` for mute, `Space` for pause/resume) in `src/routes/+page.svelte`.
  - Replaced read-only progress bars with accessible seek range sliders (`century-scrubber`) while preserving indeterminate buffering state.
- **Reliability & idle CPU fixes**:
  - Added `AbortController` and sequence-number guards to `loadBroadcastForDate` and `loadKfoxStream` so rapid date switching cannot let stale responses overwrite newer broadcasts.
  - Auto-parked the dial `requestAnimationFrame` loop when powered off and idle while keeping dial inertia responsive on flick/wheel and ticking the NAA chronometer on a 1-second standby interval.
  - Switched `PhosphorOscilloscope.svelte` and `AnalogVuMeter.svelte` to `$effect` so 0 animation frames run while powered off.
- **Hardened validation, offline-safe tests, and landmarks**:
  - Hardened `isValidIsoDate` in `src/lib/server/broadcastService.ts` with UTC calendar round-trip validation and `1900–1939` era bounds (rejects impossible dates like `1926-02-29` and `1926-99-99`).
  - Mocked German, French, and Dutch Wikipedia wikitext responses in `tests/europeStation.test.ts` so `npm test` runs reliably offline.
  - Expanded `LANDMARK_DATES` in `src/lib/utils/formatters.ts` from 4 to 10 verified 1926–1927 US and European broadcasts.
  - Added `tests/playbackControls.test.ts` (4 tests) and expanded date validation tests in `tests/phase2Pipeline.test.ts`.

### 2. Accessibility & dual 1926 visual direction (UI commit)
- **Typography & layout (`src/app.html`, `src/app.css`, `src/routes/+page.svelte`)**:
  - Loaded `Newsreader`, `IBM Plex Sans`, and `IBM Plex Mono` (`display=swap`) with Newsreader used for mastheads, dates, headlines, and 65ch broadcast transcripts.
  - Switched root wrapper to `min-h-dvh` with `data-skin` token switching, unified `focus-visible` rings, 44px coarse-pointer touch targets, and 1px SVG icons replacing emojis/unicode glyphs.
  - Added a non-intrusive `Power On Receiver` banner in `LiveConsolePanel.svelte` while in Standby.
- **Two calibrated 1926 skins (all primary, muted, and accent pairs verified >= 6.24:1 WCAG AA)**:
  - **Broadcaster's Desk (`data-skin="desk"`)**: 1926 Dessau Bauhaus newsroom with warm plaster / architectural charcoal, hairline grid dividers, and natural walnut / warm oak accent.
  - **Listener Receiver (`data-skin="lab"`)**: Restrained 1926 Parisian Art Deco cabinet in deep forest green / warm cream with stepped double-hairline bevel, matte antique brass/gold accent, asymmetric 7/5 instrument control strip, and updated `Keys 1–6` preset label.
- **Verification**: `npm run check` (0 errors, 0 warnings), `npm test` (8 files, 44/44 passed), and `npm run build` all green.

## Deferred to next session (Proposal 3 — Skin parity & station identity)
1. **True auxiliary station locations**: Display real locations for `WCC-MARCONI` (Chatham, MA), `NAA-TIME` (Arlington, VA), and `KFOX-78` (Great 78 Archive) in both skin headers instead of retaining the last broadcast station's city.
2. **Listener Receiver KFOX-78 drawer**: Render the `KFOX-78` 78rpm playlist inside the collapsible Program Guide drawer in `BraunLabSkin.svelte` (matching `BroadcasterDeskSkin.svelte`).
3. **Shared receiver controls & dial parity**: Extract shared station/date/volume controls to eliminate drift between skins and evaluate bringing the vernier drag/wheel dial into Broadcaster's Desk.
