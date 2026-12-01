# Picture Craft — inspect, edit, inspect

Picture Craft is the Editor's source-grounded composition and picture quality pass. Like Audio Craft, use diagnostics to make an explicit edit in the existing video.md, then inspect the new revision. Markcut does not decide which subject matters, choose crops, track objects automatically, or change the document. No independent timeline or project format.

## 1. Read spatial evidence

Visioner does not automatically run spatial inference. After the Timeline identifies a clip whose composition needs attention, request only the source times needed:

```sh
markcut inspect input/media/003.mov --spatial --at 12,18.5,30
# For an image, use --at 0. Use the authorized ITT profile for the source.
```

`--at` here means original **source** seconds (up to 24 distinct times, batched in groups of six); Picture Inspect below uses presentation seconds instead. The command returns validated `samples[].sourceSeconds` and `subjects[]` (label, normalized display-oriented [x,y,width,height], visibility, confidence). It merges observations into existing `metadata.json` for that exact filename and reuses matching verified times by source SHA-256 and ITT/profile. For standalone media with no metadata entry, pass `--output report.json` to retain/reuse its observations; no new Visioner metadata is fabricated.

Boxes are approximate sampled observations, not exact detection or continuous tracking. Read actual source frames for missing, stale, low-confidence, fast-motion or derived-asset evidence. Missing or failed observations remain UNVERIFIED. Never substitute guessed positions for observations. Do not bulk-infer every source before the Timeline.

## 2. Inspect the current executable edit

```sh
markcut inspect video.md --picture
markcut inspect video.md --picture --at 0.5,3.2,17.0
```

Prepared local media only; no generation, no source-document writes. The default samples shot midpoints (prefer a nearby observed source-time box within each clip) and first/last frames, capped at 24 evenly selected timestamps; use --at (presentation seconds, at most 24) for exact disputed moments, including start/end and maximum zoom of a motion. Read the returned picture.json and PNGs in the revision-specific .markcut/inspect/picture folder. These are real Remotion stills, including compiled effects/overlays. The report lists active leaves and source time, RGB/luma histogram, luma range, dark/bright fractions and edge gradient (downsampled RGB statistics, not color-managed grading or perceptual sharpness).

For a simple single native image/video with matching source-time spatial evidence, outputBbox and visibleFraction estimate the portion of the observed source box inside the canvas. They do not establish actual subject visibility behind another object. CSS transforms, effects, transitions, overlays, JSX, uncertain dimensions, missing/derived source evidence and unmatched times require actual-frame judgment; never treat an unverified projection as PASS. Check face, hands, story-relevant object, headroom, action direction, legible captions and safe areas, intentional offscreen motion. No hard universal luma or clipping thresholds.

## 3. Editor authors the correction

Both native image and video accept explicit `fit:contain|cover|fill` and `objectPosition:[x,y]` (normalized alignment fractions, 0=start, 1=end). This is CSS object alignment, not a subject center: for a wide source in a portrait canvas, 1 aligns the right edge and 0 the left edge. Legacy defaults remain image contain and video fill. Examples:

```md
- image src:assets/still.jpg duration:2 fit:cover objectPosition:[0.9,0.5]
- video src:input/media/cook.mov startFrom:4 endAt:7 duration:3 fit:cover objectPosition:[1,0.5]
```

Pick the crop yourself from actual evidence. If a wide crop cuts out another important object, use contain, a different shot or an authored layout rather than always zooming. Use the documented existing CSS style, native effects/customKeyframes and Remotion JSX for deliberate position, scale, motion, overlays and scoped masks. Never add duplicate video audio when making a visual copy layer (volume:0). Avoid combining native alignment with conflicting CSS object-fit/object-position. Inspect motion at boundaries and intermediate points. Keep intentional Shotcraft motion intact; only change timing when the story requires it.

Correct exposure/white balance before creative style; preserve natural skin and snow. Use native visual-leaf `filter:"brightness(1.1) contrast(1.15) saturate(1.05)"`, `blendMode:soft-light|multiply|overlay|screen|darken|lighten|hard-light|normal` and `opacity:0.25`. Native filter supports brightness/contrast/saturate 0–4 and grayscale/sepia/invert 0–1 (multipliers or percentages). The filter applies once; do not duplicate it in style. Discover `markcut recipes list --category picture`: `markcut:soft-light-grade` and `markcut:dehaze-blend` are executable XHS-inspired experiments, not exact CapCut sliders or a physical dehaze algorithm. Compare actual frames and preserve skin color; use low layer opacity. Object-level segmentation/tracking remains outside the native geometric mask capability; the Editor authors the selected region and any motion.

## 4. Masked enhancement layers (native image/video)

Use the same media in a parallel layer with independent filter, blendMode, opacity and mask. Keep the original media untouched. A duplicate video enhancement layer must be muted (`volume:0`), with matching source trim, speed and fit. Use `markcut recipes show markcut:regional-soft-light` for the XHS-inspired local soft-light technique.

```md
## Local-Grade
layout:parallel
- image src:assets/source.jpg duration:3 fit:cover
- image src:assets/source.jpg duration:3 fit:cover filter:"brightness(0)" blendMode:soft-light opacity:0.25 mask:{"type":"ellipse","space":"layer","center":[0.65,0.4],"size":[0.4,0.5],"feather":0.35}
```

Mask values are strict JSON (quoted keys and strings). Native masks use the explicit `space:"layer"`: normalized coordinates of the local layer box, after object-fit/crop, before ancestor transforms. This is not a source-image bounding box; the Editor maps the subject to this space using actual frames. Do not pass source-space coordinates or combine with conflicting CSS mask properties.

- `ellipse` and `rectangle`: center [x,y] in [0,1], size [width,height] in (0,1], feather in [0,1] as a fraction of the half-size; 0 gives a hard edge, 1 feathers to the center. Shapes can extend off-edge.
- `gradient`: CSS angle in degrees (-360 to 360), start and end in [0,1] with start < end, transparent at start and opaque at end. E.g. `mask:{"type":"gradient","space":"layer","angle":90,"start":0.2,"end":0.8}` reveals progressively left to right.
- `alpha`: `mask:{"type":"alpha","space":"layer","src":"assets/masks/region.png"}`. A prepared local PNG's alpha channel is used, not luminance. Opaque pixels reveal the layer, transparent pixels hide it; opaque black is not transparent. The alpha asset stretches to the layer box; prepare matching output aspect/geometry. Preserve its actual alpha bytes in hosted preview. Static alpha PNG only; no native video-mask playback or segmentation.
- Geometric keyframes use complete shape or gradient fields and increasing `time` in **clip-local presentation seconds** (not source time). Interpolate linearly from base at 0, with a time-zero keyframe overriding base; hold the last keyframe. For example:

```md
- video src:assets/clip.mp4 startFrom:4 duration:2 volume:0 filter:"brightness(1.2)" mask:{"type":"ellipse","space":"layer","center":[0.25,0.5],"size":[0.3,0.5],"feather":0.2,"keyframes":[{"time":1,"center":[0.75,0.5],"size":[0.4,0.6],"feather":0.4}]}
```

Editor chooses each location, size, feather and timing; Markcut only interpolates authored values and composites layers. Inspect endpoints, intermediate positions and the boundary of the mask at identical timestamps before/after. A mask makes automatic subject visibility projection opaque; rely on real frame evidence and playback. A brush or object contour can be supplied as a prepared alpha PNG, but automatic tracking and source-space projection are not implemented.

## 5. Verify and review

Run markcut verify, then repeat picture inspection at the identical presentation timestamps for before/after; inspect actual PNGs, not only numbers or declared style. Record scene/source times, evidence and chosen correction in instruction-picture and actual inspection evidence. Known unintended clipping/obstruction or excessive correction requires revision; unavailable evidence is UNVERIFIED. Keep source assets unchanged. If timing changes, remap cues, sound and source references; re-inspect impacted crafts. Producer owns full render/decode, not creative correction.

## Deferred: object segmentation and tracking (P2)

Keep native geometric masks and static alpha PNGs as the current workflow.
Future investigation: evaluate SAM 3 through the Qwen-MM-Plugins segmentation
integration or a suitable hosted service. Treat it as a separate inference
backend, not a capability of the existing Bailian Omni adapter; verify provider
availability, cost, hardware and mask quality before adopting it. Run segmentation
only for Editor-selected source intervals that need object contours, then
preserve source timing and geometry when compositing masks. No dependency,
automatic tracking, provider change or additional Agent is required today.
