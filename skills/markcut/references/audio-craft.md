# Audio Craft

Load for music selection, rhythm, sound design, mixing and continuity.
The project owns creative choices and acceptance; Markcut owns the tools.
Keep video.md authoritative and preserve separate source sound, narration,
BGM, ambience and SFX. Choose sounds for narrative purpose, not quota.
See [Sound effects](../docs/sound-effects.md) for asset syntax.

Workflow: music inspection → rhythm/picture cut → baseline audio inspection →
signal-driven mix proposal → reviewed gain → re-inspect and verify playback.

## Music inspection

```sh
markcut inspect music.mp3 --music
markcut inspect music.mp3 --music --output music.profile.json
markcut inspect music.mp3 --music --refresh
```

The Node CLI calls the bundled, offline Librosa analyzer through `uv run --script`
when analysis is needed (Python 3.11/3.12 and pinned dependencies; uv can install
dependencies on first use). Matching v2 Librosa profiles are reused by SHA-256
without launching Python. Default output is the source sibling
`<stem>.profile.json`; an explicit `--output` is a separate JSON file, not a
directory. Outdated music profiles or changed source hashes trigger fresh analysis and atomic replacement; unrelated JSON is rejected. `--refresh` explicitly recomputes a current profile. The source audio is not modified or uploaded.

The receipt points to the profile containing estimated BPM, source-relative
`beat_times_seconds`, `onset_times_seconds`, relative `beat_strengths`
(normalized local onset energy, required in v2), four-second
energy windows and candidate structural sections. These are not confirmed
downbeats, semantic song sections, vocal detection or musical rights evidence.
Silence/insufficient rhythmic evidence may have null BPM and no beat grid.
For a 1x audio trim, subtract its source offset from selected beat times to
obtain presentation-time cut candidates; do not cut every beat. Editor chooses
musical accents and picture sequencing. The renderer remains deterministic;
this command does not alter rhythm node behavior or render any media.

## Rhythm

Use the measured music profile to choose accents. At 1x, source beat B from
a bed trimmed at S and placed at timeline T lands at T+B-S. Subtract the
rhythm node's timeline start to obtain local spots. Choose meaningful holds,
not every beat. One increasing spot per visible child; give an explicit
final duration and keep the first spot at zero for immediate pictures.

```md
- rhythm id:highlight spots:[0,0.8333333333333334,1.7,2.566666666666667,3.4,4.266666666666667] duration:5.133333333333333
  - image src:assets/highlights/01.png
  - image src:assets/highlights/02.png
  - image src:assets/highlights/03.png
  - image src:assets/highlights/04.png
  - image src:assets/highlights/05.png
  - image src:assets/highlights/06.png
```

Illustrative times only. Use actual measured accents and output-frame
boundaries. Omit src when the continuous root BGM owns audio. See
[Rhythm grammar](../docs/markdown-descriptive.md#rhythm); no beat analysis
runs during rendering.

## Sound inspection and gain

`markcut inspect video.md --audio` compiles the prepared local-media document without
generating new TTS, images, video or subtitles. It returns a JSON receipt with
`audio-report.json` and `audio-timeline.svg` paths under
`.markcut/inspect/audio/`; `--output <directory>` overrides the report location.
The report maps scene/stream ID (or tree path), source trim, presentation time,
background repeats, decoded source/effective RMS and peak (250 ms buckets),
low-energy ranges, and existing root WebVTT plus source WebVTT referenced by
media `metadata.json`. Source PCM is cached by file identity under ignored
`.markcut/inspect/`; inspect again after edits. The estimated combined signal
is not an actual render or subjective listening result. Missing/unresolved
media, remote sources, multiple embedded audio streams, opaque components and
non-unit rate are explicitly diagnosed. No speech separation or inference.

For mixing, inspect each occurrence's `sourceMetrics` and `effectiveMetrics`:
RMS, estimated integrated EBU R128 LUFS and loudness range, plus six frequency
bands (0–8 kHz). Each 250 ms signal bucket also includes sampled band energy.
`trackComparison` gives aligned background/other RMS and background-minus-speech
proxy differences (broadband and 1–4 kHz) for cue-linked original audio or declared
narration. A missing cue is not proof of silence; mixed camera sound is not
isolated speech. The 16 kHz PCM decode, sampled FFT and power sum are estimates,
not perceptual masking detection, true peak or full-band rendered loudness.
Silence/short clips can have null LUFS. Use the comparison to decide whether
to restore music after speech, change gain, choose less competing music or
apply justified EQ/dynamics to a separate prepared local copy using FFmpeg.
Markcut does not implement native EQ/compressor properties: preserve the
original, source timing and independently authored streams, verify the
processed file and re-inspect. Never add undocumented DSL properties.

For continuous, audio-driven balance, inspect `sourceActivity` and
`effectiveActivity` (50 ms decoded RMS, peak, approximate 180–4000 Hz energy)
and `audioContinuity.boundaries` (100 ms foreground RMS before/after sound
boundaries and mixed sample-step amplitude). Large changes are review cues, not
automatic defects; intentional silence and sound bridges may be valid.

## Signal-driven mix plan

Generate an offline sidechain gain proposal with the same inspector:

```sh
markcut inspect video.md --audio --mix-plan '{"bedId":"music","controlIds":["walk","voice"],"start":5,"end":40,"baseGain":0.38,"minGain":0.08,"targetDb":-8,"thresholdDb":-42,"attack":0.25,"release":0.9,"hold":0.35,"lookahead":0.15}'
```

Choose the exact decoded, non-muted, 1x foreground controls and the single
continuous 1x root music bed by authored ID. `start/end` are global timeline
seconds within the bed; choose the actual body window, preserve the opening and
ending. The proposed `signalMix.gain` is a **replacement** clip-local gain
curve for that bed, not a second gain factor. Actual foreground energy and
background-versus-foreground balance drive it; subtitles never drive the
detector. Attack/release/hold/lookahead are seconds, targetDb is relative
background level, thresholdDb is a detector threshold, not an acceptance
threshold. Select parameters from measured signals, not a universal preset.
Activity is an energy proxy, not a trained speech classifier; ambient sound
may trigger it and quiet speech may be missed. Inspect the proposed evidence,
apply the reviewed curve to the existing gain, then re-inspect the entire mix
and revise as needed. Never blindly accept an estimate or double-duck.
For source seams, use motivated short fades or independent source-backed audio
J/L bridges when justified, preserve source timing, and re-inspect; the command
does not automatically alter tracks or create crossfades.

## Apply the mix and verify

Write edits directly on existing streams, preferably with a unique authored ID:

```md
# video
layout:series
- audio id:music src:assets/music.wav isBackground:true gain:[[0,1.5],[3,1.5],[3.4,0.4],[8,0.4],[8.4,1]]
## Walk
layout:parallel
- video id:walk src:input/001.mov startFrom:5 endAt:11 duration:6 volume:0.8 gain:[[0,0.5],[1,1.5],[5,1.5],[6,0.5]]
```

`gain` is a linear amplitude multiplier (0–4), not decibels. Effective volume =
`volume * gain`; omitted gain is 1, and volume 0 remains mute. Keyframe times
are clip-local presentation seconds after trim/placement; strictly increasing,
linear interpolation, hold first/last value outside the keyed interval. The
envelope repeats with a background loop. A scene-relative sound adjustment
moves with that scene; revisit global music timing after structural changes.
Authored gain documents retain all sounds in the Remotion graph in hosted
preview rather than extracting a separate automatically ducked background bed.
Test actual preview/render; amplification or combined tracks can clip, and
browser/platform media limitations may affect playback. Do not claim subjective
quality from the estimated report alone. Pre-mixed audio cannot be independently
adjusted by component unless the original stems are still available.

## Review

Compare before/after windows, especially the body independently of the opening.
Check audibility, foreground priority, spectral competition, sound seams,
releases, fades, estimated clipping and unintended silence. Use motivated
source-backed sound bridges. Keep creative thresholds case-specific.
Resolve material diagnostics or state limitations. Run markcut verify video.md
and inspect actual playback/MP4 when available; unavailable listening remains
UNVERIFIED. Record evidence in the project's existing records.

Record meaningful music, SFX, continuity and gain/mix choices in `instruction-sound` on the affected root, scene or stream. Verify the actual authored audio; the reason is not a gain control or a second timeline.
