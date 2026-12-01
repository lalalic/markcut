# Markcut Developer Reference

> Markdown-to-video engine. Describe scenes in markdown, get a rendered video with TTS narration.

## Quick Start

```bash
npm run render storyboard.md                        # render markdown → MP4 (9x16 default)
npm run preview storyboard.md --edit                # live preview with auto-reload
npm run preview storyboard.md --storyboard          # fast structure preview (skips TTI/TTV, shows prompts as placeholders)
npm test                                             # unit + integration tests
npm run typecheck                                    # TypeScript type check
```

## Vision performance

Vision processes up to two distinct video stems concurrently, with ASR and
whole-video VTT submitted independently (default queues: `media-stt` and
`media-ai`, one active job each; local media preparation uses `media-local`).
Trusted profiles can declare an operation-specific `visionQueue` policy:
```json
{"visionQueue":{"itt":"direct","vtt":"direct","stt":"direct","agent":"direct"}}
```
Each omitted operation defaults to `queued` (or inherits its parent policy).
The policy only affects Visioner and source spatial inference; local media
preparation and render/generation queues remain unchanged. Direct mode retains
the existing two-video bound (up to four simultaneous vision/speech calls per
run), provider deadlines and failure handling; no automatic paid retries.
Replacing a provider template in a child profile or via a CLI flag defaults
that operation back to queued unless the child explicitly opts into direct.
`markcut --show-clis` reports the effective policy. Queue policy does not
invalidate existing inference caches.
Custom queue templates may expose `{queue}`; a fixed queue intentionally
serializes requests. Segment analysis reuses exact observed passages from
whole-video evidence, falling back to direct segment VTT for missing evidence
or independent orientation confirmation. Segment `visionEvidence` and
`visionTimeBasis` distinguish reused evidence from direct source clips.
Per-video progress reports wall durations including queue wait, not provider-only
latency. Visioner no longer infers subject boxes. Use
`markcut inspect <source> --spatial --at <source-seconds,...>` after selecting
the Timeline; it caches verified observations in the source metadata (or an
explicit standalone report).

## Video selector

Native and hosted Previewers use a single top-right selector for the original film,
named Markdown variants and explicitly
collected Markdown documents (`previews` frontmatter) and optional Vision Metadata (`vision_meta` frontmatter).
Native Preview compiles the named variants automatically unless an explicit
`--variant` selection limits the compiled set. Hosted and Neo Mobile previews
include the available variants in the same compiled-media contract. Collected documents are read-only: review approval remains tied to the film.
See [Preview documents](../skills/markcut/docs/markdown-descriptive.md#preview-documents-caller-owned-intermediate-artifacts). The shared document collector validates relative confined files; hosted revisions publish immutable `.documents.json` companions and native preview uses `/api/preview-documents`.

## Input formats

| Format | CLI | Description |
|---|---|---|
| Markdown | `markcut render storyboard.md` | `## Scene` headings, `- image src:...` bullets, `script:"narration"` |
| Descriptive JSON | `markcut render video.json` | Same schema as markdown, JSON syntax |
| Compiled JSON | `markcut render tree.json` | Pre-compiled stream tree (no pipeline needed) |

See [docs/markdown-strict-descriptive.md](docs/markdown-strict-descriptive.md) for the complete markdown syntax reference.

## Key concepts

- **Scene** — narrative unit with `name`, `script` (TTS), `instruction` (visual intent), `children`
- **Layout** — `parallel` (simultaneous), `series` (sequential), `transitionSeries` (sequential with transitions)
- **Script → TTS → STT** — `script` field generates edge-tts audio, whisper transcribes to VTT subtitles
- **Theme** — preset colors/fonts/effects: `cinematic`, `neon`, `minimal`, `corporate`
- **TTL config** — root-level `tts.cli`, `tts.voice`, `tts.rate` with per-scene `tts` overrides
- **Subtitle** — root-level VTT overlay from merged per-clip STT. Not a tree node. Supports animated caption types (`typewriter`, `fade`, `bounce`, `glowing`, etc.) via `remotion-subtitle`, HTML in cue text, and per-cue `<Sequence>` rendering for zero CPU when inactive.

## Stream types

| Type | Purpose |
|---|---|
| `root` | Canvas config: width, height, fps, theme, subtitle, stylesheet |
| `scene` | Storyboard container: name, layout, script, children |
| `folder` | Internal container (series/parallel) |
| `image` | Still photo with fit mode |
| `model3d` | GLB/GLTF in frame-synced Remotion `<ThreeCanvas>` (turntable/orbit, camera, scale) |
| `video` | Video clip with startFrom/endAt trimming, playbackRate |
| `audio` | Soundtrack/SFX with foreground ducking |
| `component` | External React component by componentName + props |
| `effect` | CSS keyframe animation wrapper (fadeIn, zoomIn, bounceIn, etc.) |
| `include` | Embed external video JSON (file, URL, or data URI) |

## CLI

```bash
markcut render <file.json|.md> [--output path]
markcut preview <file.json|.md> [--edit] [--label] [--port 3001]
markcut preview <file.md> --delivery event --event-template /absolute/event.json
```

For Codex/terminal event delivery, `preview --delivery event` uses the hosted MCP compiler and stores the review on Neo Master. Neo Master sends an APNs notification; Neo Mobile fetches the request when opened and publishes an **asynchronous** Event after human review. Every hosted MCP Preview also sends a phone notification, independently of the result-delivery mode. Text-only previews without a Relay Event Template are read-only on phone. The `--event-template` file must follow Relay's canonical `task.interactive_decision` Contract. See `skills/markcut/references/mobile-event-preview-cli.md`. Only `text` (native preview) and `event` (phone-review route) are supported.

## Project structure

```
src/
├── entry.tsx              → MarkCut + DescriptiveComposition
├── descriptive/           → Compiler, markdown parser, resolve pipeline
├── types/                 → React renderers (one per stream type)
├── schema/                → Zod stream tree schemas
├── themes/                → Theme presets + ThemeProvider
├── render/cli.mjs         → CLI entry
├── render/tts.ts          → TTS via CLI template + variable substitution
├── player/pipeline.mjs    → Bundled pipeline (server imports this)
├── player/server.mjs      → Unified server (--edit, --label, preview)
├── player/components/      → React control components (edit, label, variant bar)
│   ├── index.ts
│   ├── EditControls.tsx
│   ├── LabelControls.tsx
│   └── VariantBar.tsx
└── tests/                 → Vitest integration tests
```

## External component contract

Register components at render time:

```tsx
<MarkCut
  root={descriptiveJson}
  compose={{ components: { AnimatedHeadline, StatCounter } }}
/>
```

In descriptive markdown:

```md
- component componentName:StatCounter duration:3 props:{value:42}
```

Components receive props as defined in the descriptive JSON. No eval, no JSX parsing — just `React.createElement(registry[name], props)`.
```

## Stream Tree Architecture

### Core Concept

Everything is a **stream tree** — nested JSON nodes keyed by `type`.
The tree is validated by Zod and rendered by Remotion via recursive React components.

```json
{ "id":"root", "type":"root", "width":1080, "height":1920, "fps":30,
  "isSeries":true, "transition":"fade", "children":[...] }
```

### Composition Rules

| Concept | Rule |
|---------|------|
| **Series** (`isSeries:true`) | Children play sequentially. Optional `transition` (fade/slide/wipe/flip/clockWipe) + `transitionTime` (default 0.5s). |
| **Parallel** (`isSeries:false`) | Children play simultaneously. Duration = max child duration. |
| **Background** (`isBackground:true`) | Loops for parent duration. Excluded from duration calculation. |
| **Timing** | Every leaf carries base fields `start`/`end` (seconds, relative to parent) + optional `startFrom`/`endAt` (source trim) + `duration` (convenience). `end` is the source of truth; `duration` normalizes to `end = start + duration` when `end` is absent. Inside series parents `start` is 0 (positioning is implicit). |
| **Scene** (`type:"scene"`) | UI storyboard card; engine treats as folder. Has `name` + `description` + `script`. |

### Duration Calculation

Computed by `getDurationInSeconds()` in `src/utils/index.ts`:
- **Leaf nodes**: duration = `leafEnd(stream)` = `end ?? (start + duration)` (single deterministic read; `start`/`end`/`duration` live on the base node)
- **Series**: sum of children durations minus transition overlaps
- **Parallel**: max of children durations
- **Background children**: excluded from calculation
- **Include with `src`**: treated as leaf (duration from base `end`)
- Sets `durationInSeconds` on every node as a side effect

### Stream Types

All types share base fields from `BaseShape`: `id`, `name`, `title`, `description`, `script`, `src`, `style`, `visible`, `isBackground`, `start`, `end`, `duration`, `startFrom`, `endAt`, `durationInSeconds`.

| Type | Purpose | Key Fields |
|------|---------|------------|
| `root` | Canvas container | `width`, `height`, `fps`, `isSeries`, `transition`, `stylesheet` |
| `folder` | Group children | `isSeries`, `transition`, `children[]` |
| `scene` | Storyboard node (alias for folder) | `name`, `description`, `script`, `children[]` |
| `image` | Still photo | `src`, `fit` (contain/cover/fill) |
| `model3d` | Three.js GLB/GLTF model | `src`, `motion`, `turns`, `rotation`, `camera`, `autoFit` |
| `video` | Video clip | `src`, `volume`, `playbackRate` |
| `audio` | Soundtrack/SFX | `src`, `volume`, `foreground` (ducks parent) |
| `subtitle` | Text overlay | `src` (text/VTT) or `cues[]`, `fontSize`, `style` |
| `component` | Built-in `<Markdown>` | Renders markdown with GFM. Props: `source`/`children`, `plugins`, `components` |
| `component` | Built-in `<Mermaid>` | Renders Mermaid diagrams as inline SVG. Props: `source`/`children`, `theme` |
| `component` | React component | `componentName`, `props`, `src` (remote ESM) |
| `effect` | CSS animation wrapper | `animation`, `customKeyframes`, `children[]` |
| `rhythm` | Beat-synced slots, optional looping audio | `spots[]`, `duration`, `children[]`, optional `src` |
| `map` | Route visualization | `waypoints[{lat,lng,label}]`, `routeColor` |
| `include` | Embed sub-tree | `src` (path/URL/data URI), `children[]` |

## Key Implementation Details

### Folder.tsx — Series/Parallel Engine

- `FolderLeaf` is the recursive workhorse that renders all stream types
- For `isSeries:true`: uses Remotion `<Series>` or `<TransitionSeries>` (if transition set)
- For `isSeries:false`: renders children as parallel `<Sequence>` elements
- Each child's duration comes from `child.durationInSeconds` (set by `getDurationInSeconds`)
- Transition elements are interleaved between series children
- Background children are wrapped in `<Loop>`
- Scene nodes delegate to `SceneLeaf` → `FolderLeaf` (identity)
- Effect nodes delegate to `EffectWrapper` → `FolderLeaf`

### Video.tsx — startFrom/endAt Trimming

- Uses Remotion `<OffthreadVideo>` for CPU-efficient video decoding
- `startFrom` / `endAt` on the base node trim the source video (in seconds)
- `playbackRate` is capped at 1 (`Math.min(1, ...)`) so source longer than timeline plays at normal speed and is truncated by the Sequence
- **Critical formula**: `OffthreadVideo endAt = startFrom_frames + ((endAt_source - startFrom_source) * fps / playbackRate)`
  This sets `endAt` beyond the actual source end when `playbackRate < 1`, which prevents Remotion from rendering blank frames before the Sequence ends.
- `endAt` without explicit value falls back to `stream.durationInSeconds ?? end - start`

### Rendering Pipeline

1. `Root.tsx` reads `getInputProps()` → parses via Zod `rootSchema`
2. `getDurationInSeconds()` stamps `durationInSeconds` on every node
3. `Composition.durationInFrames` is set to total duration
4. `MarkCut` wraps everything in `ComposeContext` + `ThemeProvider` + `AbsoluteFill`
5. `FolderLeaf` recursively renders the tree

### CLI Usage

```bash
node src/render/cli.mjs render <file.json> [--output path]
node src/render/cli.mjs render --template <id> --data <data.json>
node src/render/cli.mjs preview <file.json> [--edit] [--label] [--port 3001]
node src/render/cli.mjs templates
```

### Player Server (Edit Mode)

- `--edit` flag starts a live-reload loop: edit JSON → player auto-refreshes
- `--label` flag starts a labeling UI for selecting and annotating media
- `--port` flag sets the server port (default 3001)
- Unified server: `server.mjs` serves all modes (preview, edit, label). React control components in `components/`.
- **Persistent AI agent via `pi --mode rpc`** (one cold start, many edits): at boot, `startAgentProcess()` spawns the configured agent CLI (`DEFAULT_AGENT_CLI`) with `--mode rpc` appended (the `-p/--prompt` flag is stripped — prompts arrive over stdin). Each `/api/edit` POST writes `{"id","type":"prompt","message"}` to stdin and resolves on the streamed `agent_settled` event (NOT idle-timeout guessing — pi's default interactive mode is a TUI, not a stdin REPL, so text/stdin mode does not work). Assistant text is collected from `message_end` events (`message.role==="assistant"`, text content blocks). `--session-id` (derived from the file path) resumes conversation history from disk across restarts. Do not revert to one-shot `spawn` per edit — that re-incurs the full cold-start every request.

## Testing

### Test Framework
- **Vitest** with custom config in `tests/vitest.config.ts`
- Non-parallel (`pool: "forks", fileParallelism: false`)
- 600s timeout per test (integration tests render real MP4s)

### Key Test Utilities (`tests/utils.ts`)

| Function | Purpose |
|----------|---------|
| `renderFixture(path, opts)` | Render a stream tree JSON → MP4 using `npx remotion render` |
| `renderScenes(path, opts)` | Render scene-based video.json using `Main16x9` composition |
| `getVideoInfo(path)` | Extract metadata via ffprobe (duration, dimensions, FPS, audio) |
| `extractFrame(video, time, out)` | Extract PNG frame at timestamp via ffmpeg |
| `isFrameNonBlank(path)` | Check center pixel isn't black (>10 in any RGB channel) |
| `getFrameFileSize(path)` | Get PNG file size (proxy for visual content) |
| `extractAudio(video, out)` | Extract audio track to WAV |
| `transcribeAudio(path)` | Run whisper STT on audio |

### Test Categories (30 tests)

1. Basic Rendering — empty composition, dimension verification
2. Image + Subtitle — image rendering, inline/VTT/karaoke subtitles
3. Effects — fadeIn, bounceIn, custom keyframes
4. Map Rendering — canvas route visualization
5. Audio Rendering — audio track, non-silent verification
6. Include — nested composition via include
7. Full Feature Combination — multiple features
8. Scene Node — scene-based rendering
9. Audio STT — speech-to-text verification via whisper
10. Multiple Aspect Ratios — 16x9, 9x16, 1x1
11. Cross-Stream Types — parallel rendering, effect-wrapped children
12. Frame-Accurate — timeline consistency, frame count
13. Description Field — schema validation, render preservation
14. Scene as Folder Alias — scene/folder interchangeability
15. **Video startFrom/endAt Trimming** — video trimming + photo in series

### Running Tests

```bash
npm test                    # all tests
npm run test:integration    # render integration tests only
npx vitest run tests/render.test.ts -t "Test Name"  # single test
```


## Adding a new built-in component

Built-in components are always available in `jsx:"..."` fields without imports. To add one:

1. **Create the component** in `src/components/<Name>.tsx` — a standard React component.
2. **Export from barrel** — add the re-export in `src/components/index.ts` and add the name to `BUILTIN_COMPONENT_NAMES` in `src/components/builtin-registry.ts`.

## 3-Level Authoring Workflow (historical implementation)

| Level | Format | Purpose |
|-------|--------|---------|
| **Label** | `labels.json` | Browse media, label clips, add descriptions |
| **Storyboard** | `storyboard.json` | `scene` nodes with high-level structure + script |
| **Assemble** | `video.json` | Full stream tree with all types, render to MP4 |

### Script → TTS → STT → VTT Pipeline

Every node carries an optional `script` field for narration/dialogue text. The pipeline:
1. **Storyboard** — agent writes `script` on any node (scene, folder, leaf) as narrative text
2. **TTS** — walk the tree, collect all `script` values with node id + timing, generate WAV audio per segment via `edge-tts`
3. **STT** — transcribe each TTS audio or concatenated audio to VTT via whisper
4. **Subtitle** — attach resulting VTT as a `subtitle` child node for final rendering

This separates concerns: `script` = authoring text (human/agent-friendly), `subtitle` = rendered output (timed VTT cues).

### Multi-turn Dialogue

When `script` text contains multiple `SpeakerName: text` lines (2+), the pipeline auto-expands it into a multi-turn dialogue. Each line becomes a separate audio node with `speaker` field, wrapped in a `series` container for sequential playback.

```md
- script "Ray: Hello everyone
Alice: Good day to you
Ray: Let's begin"
```

Per-speaker voices are configured via `voices` on root. Each value is extra CLI flags appended to the TTS template:

```md
voices:{"Ray":"--voice en-US-GuyNeural","Alice":"--voice en-US-JennyNeural"}
```

The speaker name is matched against `voices` map and the extra flags are appended to the TTS CLI template, naturally supporting voice cloning or edge-tts features (rate, pitch, etc.). Subtitles include the speaker prefix (`Ray: Hello everyone`).

## Dependencies

- **Remotion 4.0.469** — core rendering engine
- **React 19** — component model
- **Zod 4** — schema validation
- **@remotion/transitions** — scene transitions (fade, slide, wipe, flip, clockWipe)
- **@vis.gl/react-google-maps** — map visualization
- **immer** — state management (player app)
- **vitest** — test runner
- **TypeScript 5.6** — strict mode with `noUncheckedIndexedAccess`

## MCP Review UI Verification

For comment-editor or timeline-dot changes, verify the built MCP player in a real browser: multiline input and overlay controls, then add/select/edit/remove Overall, Scene and Spot markers on the Remotion seek bar. Unit tests alone do not prove the hosted iframe is updated.

## MCP Provider Reload After Changes

Whenever Markcut MCP server, preview UI, bridge, or bundled player code changes, rebuild the MCP bundle and reload **only the Markcut MCP provider** through Neo's provider control interface before testing or declaring the change live. Verify the running provider serves the new resource URI, then open a fresh ChatGPT iframe and check its displayed version and affected behavior. A Git push or ChatGPT tool-list refresh alone is not a provider reload. Never restart the whole Neo MCP app as a workaround; if scoped reload fails, report the live version and blocker explicitly.

## Stateless MCP review

For media served by `/preview-files/`, Markcut versions each compiled video URL with
a stable `pv` query key based on the mounted source path, size, and modification
time. `markcut.preview.media` also adds the key when reading previously compiled
revisions, so old Cloudflare-cached originals do not override the latest mobile
transcode proxy. The NeoY Rust file server validates the key and serves preview
responses with `Cache-Control: no-store`; the unmodified `/files/` route still
streams the original. No `video.md` edits are needed. See
`tests/mcp-preview-proxy-version.test.mjs`.

Older compiled video sources using `/files/` are automatically upgraded to
`/preview-files/` inside the preview scene tree, including media snapshots under
`_neoy/markcut/generated/`. Other file types and direct original URLs stay
unchanged. If an immutable compiled scene cache already exists for the same
content hash, updated proxy URLs publish a deterministic `hash-transportHash.json`
variant rather than overwriting the original hash URL. The bridge validates
both formats, and normal cache retirement removes the variants as well.

`markcut.preview` compiles and publishes an immutable revision for the calling ChatGPT conversation. The hosted app verifies the current path-keyed revision record before enabling review and sends decisions to that same conversation with `ui/message`. Neo Mobile owns its locally notified requests and delivery. Markcut does not store shared review history or poll for decisions. `markcut.preview.media({contentHash})` reads a compiled revision when a client needs its scene tree; operation status, immutable content fingerprints, media cache and safe pruning remain server-owned.

## MCP background-audio regression guard

When extracting HTTPS BGM from a preview tree, traverse the tree **before** returning the captured audio variable. JavaScript evaluates object properties left-to-right: returning `{audio, playbackRoot: strip(root)}` silently loses the BGM handle while removing the native audio node. Keep the pure extraction in `src/mcp/audio-preview-tree.ts` and run `tests/mcp-web-audio-preview.test.ts`. For user-style playback verification, check network HTTP 200, decoded duration, a running AudioContext, advancing Remotion frames, and nonzero Web Audio analyser RMS; a decoded source alone does not establish audible playback. Browser TTS must retain BGM and environmental audio, and only generated narration can be removed; listen for speech start/end to duck and restore Web Audio music gain.

## Route map framing

For `map view:route`, omit `zoom` to auto-fit geotagged stops to the Remotion composition dimensions, including 9:16 vertical output; auto-fit reserves 14% padding. The route schema and both descriptive compiler paths must leave omitted zoom undefined, or their old `zoom:10` defaults silently override the runtime fit. Explicit `zoom` and camera tweens still override fit. Verify the real browser map's zoom/center and rendered tiles, not just a successful Markdown compile or Google API HTTP response. A calculated Directions line is not proof of a recorded GPS track.

## Preview display title and question presentation

`markcut.preview({path, title?})` uses `title` as a UI and notification
display label without changing the compiled media/content hash. The optional
`mode: "questions"` is a presentation-only variant used by the Neo
`askquestions` wrapper: each compiled Scene has a Markdown question in its
UTF-8/base64-encoded `title` (prefixed `md64:`). The generic Preview UI
renders those titles as Markdown and collects one Scene comment per answer.
Only Submit is available; generic event delivery remains unchanged.
The Neo wrapper owns question generation and Relay binding, Markcut owns
Markdown rendering, compilation and opaque event delivery.

## Generic Preview event delivery

Markcut is a renderer and event transport, not a workflow or review authority. With
`review: {delivery: "event", eventTemplate: {type, source, data, responseKey?}}`,
the caller supplies an Events Bus envelope. Markcut validates only its transport
shape and basic safety constraints, preserves the opaque caller data, appends the
human decision and comments at `data[responseKey ?? "review"]`, then calls the
host Events provider with `command: "publish"`. A positive publish receipt
means **transport accepted**, not that the receiving workflow completed.

Neither Markcut Preview nor its standalone CLI interprets the event type/source,
Relay Task/Execution IDs, commits, or revision policy. The Neo Wrapper owns
Relay-specific event construction and identity verification; Relay owns Task
state and recovery. Neo Mobile follows the same generic event transport rule.
Media `contentHash` is only for compiled player retrieval and does not become
an event revision or Git identity. On event publication failures, preserve
comments/idempotency and report the transport failure; do not silently change
delivery channels.


### Music inspection

`markcut inspect <audio> --music` is the source-level analysis entry point.
`src/inspect/music.mjs` handles safe local source/output paths and exact
SHA-256 cache identity; fresh/refresh analysis delegates to the bundled
`src/inspect/music-profile.py` (pinned Librosa via uv). Only complete v2 profiles are cache hits. Outdated profiles are regenerated
with relative onset strength for every estimated beat. No Python invocation is required for cache
hits; rendering and timeline Audio Inspect remain independent of Python.

### Agent-native audio inspection

`src/inspect/audio.mjs` reads a prepared Markdown document, compiles the existing
tree, maps media occurrences onto renderer frame timing and probes local audio
with FFmpeg. The disposable report/cache is not an authoring format. It includes
source and gain-adjusted signal measurements, existing VTT cue mappings and an
estimated combined signal; opaque or unresolved media is reported explicitly.
The same report now includes sampled FFT band energy, EBU R128 loudness/LRA
on decoded 16 kHz samples, and aligned background-versus-cue-linked audio
comparisons. These are diagnostic proxies, not speech separation, a perceptual
masking model or native EQ/dynamics processing.
The inspector additionally emits 50 ms signal activity and boundary diagnostics.
An explicit `--mix-plan` JSON option returns a deterministic audio-energy-driven
sidechain envelope for a single root bed, selected foreground control IDs and a
bounded timeline interval. The proposal is read-only, independent of captions,
and uses the existing native gain contract. Existing source/renderer timing and
authorial regions outside the interval remain unchanged.
`src/utils/gain.ts` owns scalar/clip-local linear gain, shared by inspection and
Remotion video/audio leaves. Legacy volume remains unchanged when gain is absent.
The authored-gain preview keeps sound in the Remotion composition. See the
Markdown Skill reference for syntax and limits.


### Native timing corrections

`src/utils/media-timing.ts` is the shared source/presentation mapping for
VideoLeaf, AudioLeaf and Audio Inspect. Explicit video playback rate is
authoritative; local source windows are verified against video-stream extent.
The legacy HTTPS preview transport supports root background delay, trim,
loop, seek, buffering and player rate changes without duplicating the bed.
Authored gain documents retain their single Remotion audio graph. Browser TTS
defaults to authored sound for gain or ambiguous premixed tracks; substituting
standalone narration preserves its timeline interval.
