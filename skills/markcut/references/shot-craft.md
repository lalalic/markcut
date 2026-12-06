# Shot Craft — select, author, inspect, refine

Shot Craft owns creative camera language, shot relationships, movement, transitions and motivated visual storytelling. The Editor chooses the treatment; Markcut supplies authoring primitives, a recipe catalog and rendering/inspection tools. Establish a meaningful timeline first. Keep `video.md` authoritative, with concise instruction-shot reasons beside executable treatments.

Picture Craft owns composition repair, visibility, exposure and color; Audio Craft owns music, SFX and mix; Route Craft owns map/GPS implementation. Coordinate these crafts around the same story, without adding independent editing stages or effects by quota. Use project templates for brand, voice, captions and creative defaults.

## 1. Choose by story and source evidence

Inspect decisive real source frames, including action, orientation, context, detail and reaction. Build visual phrases around events rather than a slideshow. Compare a straight cut with a meaningful alternative: establishing/detail/reaction, genuine POV, look-object, cut-on-action, motion matching, associative montage or a motivated hold. Preserve source ranges and meaningful complete gestures. Digital crops cannot create a new camera angle or an unrecorded event.

Search only the relevant part of the combined catalog:

```sh
markcut recipes list --json --search "zoom"
markcut recipes list --source markcut --category keyframe
markcut recipes list --source shotcraft --category camera
markcut recipes show shotcraft:crash-zoom-punch
markcut recipes show markcut:map-route-journey
```

See [Recipe catalog](../docs/recipes.md) for namespaced IDs and ownership. Broaden the search only when needed; do not load every card or assume a fixed count. Markcut-native `executable:true` cards offer customizable snippets. Installed video-shotcraft `executable:false` cards are references: read the original card and referenced demo before adapting it. Gallery media is not an applied effect or source footage. If unavailable, use supported Markcut primitives and honest source cuts. For geography, consult [Route Craft](route-craft.md) and verified stop provenance; do not invent a route.

## 2. Author the chosen treatment in video.md

| Footage opportunity | Shotcraft reference idea | Markcut implementation | Audio consideration |
|---|---|---|---|
| Discovery or surprise | crash-zoom-punch | Short source-grounded crop with scale keyframes or cut to a genuine detail | Optional quiet accent |
| Connected actions | transition-hidden-cut, circle-match-iris | Match shape or motion; use a straight cut or a supported wipe/fade | Carry real ambience |
| Brief aside | letterspace-materialize | Timed React/JSX commentary caption, distinct from source speech | Silence or a motivated cue |
| Two real moments | card-flip-reveal | Short split-screen with actual source clips | Sound bridge |
| Quiet observation | depth-layer-moves | Slow animated crop on a real still; do not imply a new viewpoint | Natural ambience |
| Closing callback | text-as-mask | Return to an actual opening object or action; optional project title treatment | Natural ending or project motif |

For authored keyframe treatments, discover the native keyframe recipes by intent. Derive beat-zoom stops from actual clip-local music beats, choose manual subject-follow stops from spatial evidence, and inspect motion before accepting it; route sound or composition adjustments to their owning craft.

These are reference ideas, not executable recipe names by themselves. Confirm availability and exact IDs with the catalog. Native `effects` supports custom keyframe motion; use a documented `component` with JSX or JSX blocks for overlays and specialized motion. Use supported scene transitions/transitionSeries, not an invented transition name; an ordinary hard cut needs no effect. See [Markdown DSL](../docs/markdown-descriptive.md). `instruction:` and comments do not execute an effect. Never pass off generated imagery or editorial captions as recorded evidence.

Reusable component patterns include a timed thought caption (clearly commentary), an actual-frame freeze with typographic pause, a compact grounded context label, and a split-screen of genuine source clips. Verify the actual component appearance and deterministic behavior. For public reusable components, avoid remote fonts and external image dependencies. Use one motivated accent per beat, not a transition quota. Keep project branding, voice, and audio asset selections in the project.

## 3. Inspect and refine

Run `markcut verify video.md`, then compare actual before/after frames with `markcut inspect video.md --picture --at <seconds,...>` at matching presentation times. Check the relevant shot boundaries, movement extremes, subject visibility, legibility, action continuity and timing. Use actual playback or a targeted render for motion and transitions; sampled stills do not establish smooth motion or audible continuity. Use [Picture Craft](picture-craft.md) for composition correction and [Audio Craft](audio-craft.md) for sound inspection. Remove a treatment if it distracts or fails verification; label unavailable evidence UNVERIFIED. If timing changes, remap dependent sound, captions and source references. Never modify original sources.

## 4. Record the decision

Record the qualified recipe ID, applied or rejected decision, actual scene/implementation and reason in instruction-shot on the affected node. Use native trims and inline provenance for source/time associations. Record restraint when natural footage already serves the story. An applied scene must correspond to an actual executable treatment in `video.md`; a recipe name alone is not evidence. Do not create a new recipe index, effect manifest, timeline, quota or independent review gate.
