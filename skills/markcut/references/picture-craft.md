# Picture Craft — inspect, edit, inspect

Picture Craft is the Editor's source-grounded composition and picture quality pass. Like Audio Craft, use diagnostics to make an explicit edit in the existing video.md, then inspect the new revision. Markcut does not decide which subject matters, choose crops, track objects automatically, or change the document. No independent timeline or project format.

## 1. Read spatial evidence

Full Markcut Vision records `perception.spatial` on the exact source filename in existing metadata.json. `samples[].sourceSeconds` is original requested source seek time; the decoded frame may differ by a frame. `subjects[]` contains a label, normalized display-oriented [x,y,width,height] box, visibility and confidence. Boxes are sampled model observations, not exact detection or cross-frame identity. Read the actual source frame if missing, stale, low confidence, fast motion or derived assets. Never substitute guessed positions for observations. A missing observation is UNVERIFIED, not a clear frame. Old metadata can be reused for story evidence; it need not contain spatial data.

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

Correct exposure/white balance before creative style; preserve natural skin and snow. Use native visual-leaf `filter:"brightness(1.1) contrast(1.15) saturate(1.05)"`, `blendMode:soft-light|multiply|overlay|screen|darken|lighten|hard-light|normal` and `opacity:0.25`. Native filter supports brightness/contrast/saturate 0–4 and grayscale/sepia/invert 0–1 (multipliers or percentages). The filter applies once; do not duplicate it in style. Discover `markcut recipes list --category picture`: `markcut:soft-light-grade` and `markcut:dehaze-blend` are executable XHS-inspired experiments, not exact CapCut sliders or a physical dehaze algorithm. Compare actual frames and preserve skin color; use low layer opacity. Object-level mask/tracking and shader components are explicit editor-authored techniques, not automatic native features.

## 4. Verify and review

Run markcut verify, then repeat picture inspection at the identical presentation timestamps for before/after; inspect actual PNGs, not only numbers or declared style. Record scene/source times, evidence and chosen correction in existing EDL reasons/progress. Known unintended clipping/obstruction or excessive correction requires revision; unavailable evidence is UNVERIFIED. Keep source assets unchanged. If timing changes, remap cues, sound and EDL; re-inspect impacted crafts. Producer owns full render/decode, not creative correction.
