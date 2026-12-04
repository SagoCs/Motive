# AGENTS.MD — Operational Contract (Public Motive)

Living rulebook for any agent instance working on **this folder**: the public
release mirror of Motive, the local music player for Windows ("a celestial
atlas for your music"). This folder mirrors the workshop release line; it is
the codebase the world sees. Keep it clean, keep it shippable, keep it
beautiful.

## 1. Where things stand (2026-12-04)

- **Most Played** — a derived square on the Playlists lens ("In Orbit / Your
  top songs"), built from a listening counter (a play = 30s of actual
  listening; skips never count). Its world is a top-25 river with PLAY and
  SHUFFLE crown words. The square's face is a 2x2 mosaic of the top 4 songs'
  covers, degrading gracefully (3/2/1). Vanishes when nothing has been played.
- **Summon ranking** — relevance still decides who qualifies; play counts
  decide the order among equal matches (songs by their own tally, albums by
  the sum of their songs' tallies with a distinct-songs tiebreak). Albums and
  Songs cap at 5 with a "See all N more" expand row; Artists and Playlists
  stay at 5.
- **Horizon wave** — a true-decibel music visualizer above the timeline in
  fullscreen art mode and a static glow bank in normal view (60-point
  Catmull-Rom curve, power curve + peak/average blend, smooth rise/fall ease).
- **Fullscreen layout** — art capped at 55vh with one "ARTIST — SONG" line;
  mode dots in a vertical left-edge column that auto-hides (1s on open, 0.5s
  on hover-leave and mode-change); Art + Lyrics is a 50/50 split; active
  lyrics center on the exact vertical middle of the screen; fullscreen locks
  the UI/room colors to the playing song; the room uses the album's dominant
  chromatic hue.
- **Unified prompts** — all hover prompts, summon hints, and tutorial prompts
  are Sora 300, all caps, 62% translucent moonlight, no shadow.
- **Esc laws** — the album-dim instruction travels as one atomic parcel from
  the summon to the river; Esc from a dimmed album world goes straight to the
  shelf in one press.
- **Installers** — `npm run dist` builds `MOTIVE-Setup-1.0.0.exe` (nsis,
  unsigned; SmartScreen warning is accepted).

## 2. How to behave

- **Never write code or commit without the owner's express permission.**
  Discuss first, wait for the explicit go.
- **Speak in extremely simple English** — everyday words, short sentences,
  one idea per sentence; name things by what they do, not by internal names;
  when a topic has parts, split it ("Part one:", "Part two:"); say plainly
  what is unknown. If asked to explain again, explain SIMPLER, not longer.
- **Subagents are allowed** for isolated research, investigation, or testing.
- **Testing etiquette:** testing must be silent and unobtrusive. Launch
  Electron hidden (`windowsHide`, detached, `MOTIVE_HIDDEN=1`) directly from
  `node_modules/electron/dist/electron.exe` — never through a `.cmd` wrapper
  (the batch hop pops a console window). Before any probe that could produce
  sound: pause and zero **every** audio element on the page (the app has more
  than one audio path — the player and the hover preview). Never hover song
  rows in probes; previews ride their own audio element and start on hover.
  Any probe that played audio out loud is a failed probe regardless of its
  results.

## 3. The project in one look

Electron + vanilla TypeScript music player. The library is "the shelf" —
squares for artists and playlists; entering one parts the field into a river
of painted song cards. Normal view is the default playback surface; the
summon (center of the top bezel) is the search instrument, landing results in
their worlds: artists open their river, albums open the river dimmed to the
album, songs play. Playlists are user-owned (rename, delete, drag-reorder,
duplicate-name refusal); In Orbit is derived and never editable. The
fullscreen now-playing view has three modes — Art (with the live visualizer),
Art + Lyrics, Lyrics Only — chosen by auto-hiding dots on the left edge.
Lyrics come from embedded tags or lrclib, fetched automatically and written
beside the files. The transport carries loop toggle, queue world, and a
timeline lyric line. Settings is a full-screen world with three cards:
Motion, Libraries, Lyrics.

## 4. Commands

```
npm install
npm run build      # esbuild -> dist/ (main.js, preload.js, renderer iife + css/fonts + icon)
npm start          # build + launch electron (ALWAYS a cold start)
npm run typecheck  # tsc --noEmit (strict)
npm test           # LRC parser + fuzzy matcher suites -> esbuild bundle -> node --test (must stay 37/37)
npm run dist       # build + electron-builder -> release/MOTIVE-Setup-1.0.0.exe
```

Launch for verification from an agent shell: `Invoke-CimMethod
Win32_Process Create` with `cmd /c cd /d <dir> && node_modules\.bin\electron.cmd .
1> "%TEMP%\out.log" 2> "%TEMP%\err.log"`. Plain Start-Process children get
reaped by the sandbox.

## 5. Non-negotiable invariants

1. One immortal `<audio>` element owned by `PlayerService` — created once,
   never destroyed. Views are overlays; navigation must never touch playback
   internals.
2. No dev server, no HMR. Every run is build + cold launch.
3. rAF clock drives sync; never rely on `timeupdate` alone.
4. Bind event listeners exactly once at boot. Views subscribe to buses
   (`player.bus`, `appBus`, `libraryStore`); nothing unbinds on navigation.
5. Strict TypeScript, zero comments in code, no emoji.
6. All IPC passes through `preload.ts` via typed `MrApi`; renderer has no
   Node access.
7. `media://` protocol serves ONLY whitelisted roots (settings musicDirs + art
   cache dir) with path containment checks and Range support.
8. Custom properties that animate colors must be registered via CSS
   `@property` (see `--acc-*`).

## 6. Repo laws

- **This folder is the public release mirror.** It holds the codebase the
  world sees; nothing private ever lands here.
- **The belt:** before any sync from the workshop line, list every differing
  file and read the names. Any personal or unexplained file STOPS the
  transfer. After any ship, grep the mirrored `src/` for anything that does
  not belong; the grep must come back empty.
- **Commits here are local by default.** Pushing to GitHub is a deliberate,
  owner-approved act — confirm before every push.
- The folder enforces the line: never switch this folder's branch.

## 7. Module map

- `src/main/` — `main.ts` (frameless window, IPC, scan scheduling),
  `media.ts` (`media://` protocol + Range), `library.ts` (multi-root scan,
  tags/art/thumbnails/palette extraction, `index.json`), `lyrics.ts`
  (lrclib fetch/write-beside), `settings.ts` (musicDirs, migration),
  `storage.ts` (kv.json debounced persistence), `vault.ts` (drag-import).
- `src/preload/preload.ts` — the entire bridge surface (`MrApi`).
- `src/shared/` — `types.ts` (every cross-process contract; change here
  first), `fnv1a.ts` (id hash).
- `src/renderer/core/` — `player.ts` (immortal audio, queue/context, analyser
  graph, event bus), `lrc.ts` (parser, tested), `fuzzy.ts` (matcher),
  `searchIndex.ts`, `libraryStore.ts`, `playlistsStore.ts`, `playCounts.ts`
  (30s listening tallies), `mostPlayed.ts` (top-25 derivation + mosaic face),
  `palette.ts` (tone selection, horizon/stage derivation), `uiTheme.ts`
  (accent writer + fullscreen color lock), `audioBands.ts`, `moments.ts`,
  `lantern.ts` (cursor), `fx.ts` (motion flags), `bootMarks.ts`.
- `src/renderer/ui/` — `browser.ts` (orchestrator: summon, shelves, worlds),
  `overlay.ts` (fullscreen modes + dots + lyric line), `horizonWave.ts` (the
  visualizer), `lyrics.ts`, `transport.ts`, `settings.ts`, `shelf.ts` +
  `shelfSurface.ts` (the shelf engine + fields), `riverV2.ts` (river
  contract) with `artistRiverSurface.ts`, `playlistRiverSurface.ts`,
  `queueRiverSurface.ts`, `allArtistsSurface.ts`, `mostPlayedRiverSurface.ts`,
  `songMenu.ts`, `hoverLabels.ts`, `icons.ts`, `tutorial.ts`, `tour.ts`.
- `scripts/` — `build.mjs` (esbuild + icon), probes (`diag-*.mjs`,
  `probe-*.mjs`) run through the app's CDP port.

## 8. Conventions (Aesthetic Contract — "Moonlit Drift")

- `tokens.css` is the single source of truth. Backgrounds are near-black
  voids (`--void-0..2`); never pure black, never light.
- Ink is high-luminance tinted by the active song's hue; personality comes
  from hue + glow, never from dark ink or saturated fills.
- Interactive accents flow through registered `@property` colors
  (`--acc-a/b/glow`), crossfading ~700ms; priority: playing song > moonlight.
- Hover states are diluted accent mixes; selected/playing states use
  full-strength accent plus a solid left bar — hover is never selected.
- Typography: Sora (300/400/600) for display and body; IBM Plex Mono only for
  numerals/timestamps. Lyric sizes multiply `--lyric-scale`.
- Motion: drift easing `cubic-bezier(0.16, 1, 0.3, 1)`, 400–700ms; motion is
  flag-gated (`fx.wave/lantern`) and writes only transforms/custom properties.
- Forbidden: emoji as UI icons, glassmorphism cards, purple-to-blue gradient
  cliches, neon saturation, springy bounce easing.
- New settings keys MUST be added to the `settings:update` whitelist in
  `main.ts` or they silently fail to persist.
- No style rule may look at other elements (`:has()`) — it costs every open
  river world a whole-tree restyle per text change.

## 9. Hard-won lessons (selected)

- Never derive hue from low-chroma tones — near-black/near-white colors carry
  mathematically arbitrary hues. Tone selection scores chroma x prominence
  behind a neutral floor; fully neutral palettes fall back to moonlight.
- Quantizing motion values coarser than a device pixel manufactures jank.
  Round position to the device-pixel grid; never round scale/tilt/opacity.
- An animated element with a blur-class filter repaints the blur every frame.
  Static filtered elements rasterize once; never animate filtered layers
  without measuring.
- Synthetic clicks bypass pointer events; any behavior on a pointer-capture
  path must be probed with real CDP mouse input (`Input.dispatchMouseEvent`).
- A probe must verify silence across ALL audio paths, not just the player —
  hover previews ride their own audio element.
- `getBoundingClientRect` reports positions for content scrolled out of an
  inner list; scrollIntoView before measuring.
- Canvas particles: pre-allocated ring buffer, pre-rendered sprites, dirty-rect
  clearing, park the rAF when nothing is alive.
- Fading a canvas gradient to `rgba(0,0,0,0)` dims color through black — fade
  to the same color at zero alpha.
- New visual effects must register with the motion-flag system at birth.

## 10. Machine gotchas (this machine)

- NEVER write files via PowerShell `[IO.File]::WriteAllText` without
  `-Encoding utf8`; the default corrupts non-ASCII. Prefer the file-edit tool.
- After killing electron: `Get-Process -Name electron | Stop-Process -Force;
  Start-Sleep 2` before relaunch. Verify a saved PID's command line before
  stopping it (PIDs get reused by Windows).
- The owner's left monitor carries an always-on-top secondary taskbar that
  reserves NO work area; verify bottom-edge visuals through the renderer
  (CDP screenshot with clip), not the physical screen.
- A hidden window paints ~once per second; physics in probes must clamp to
  wall-clock time.
- Pipes hide exit codes (`| tail` swallows failures) — check `$?` or run
  gates unpiped.

## 11. Verification ritual

1. `npm run typecheck` clean
2. `npm test` green (37/37)
3. `npm run build` clean
4. Relaunch; confirm the app rises and stderr is empty
5. Hand-check anything visual — the owner's eyes are the final gate

## 12. Current state & open tasks

- [ ] v1 release stations: rename MotiveRevival -> Motive across
      package/exe/window/data-folder with one-time data migration; icon
      wiring; packaging pipeline polish; release smoke ritual on the
      INSTALLED build; README refresh ("how Motive works" section).
- [ ] Riders: custom frosted folder-picker; lantern art from owner SVGs;
      lantern-cursor lag in fullscreen vs normal (measure frame budgets
      first); toggle-text flicker (render on its own 1:1 layer).
- [ ] Keep this rulebook updated at every milestone stamp.
