# Audio Craft

Load for music selection, rhythm, sound design, mixing and continuity.
The project owns creative choices and acceptance; Markcut owns the tools.
Keep video.md authoritative and preserve separate source sound, narration,
BGM, ambience and SFX. Choose sounds for narrative purpose, not quota.
See [Sound effects](../docs/sound-effects.md) for asset syntax.

Workflow: story/picture timing and source inspection → multi-track design →
audio implementation → baseline audio inspection → reviewed mix → re-inspect
and verify playback.

## Mandatory multi-track design

Before implementing a new soundtrack or revising a mix, design sound for every
narrative scene in the current executable picture timeline. For a targeted
revision, retain valid existing decisions and update the affected scenes and
cross-scene boundaries. Plan the opening, body, turning points and ending,
not just the loudness of a continuous music bed.

- **Scene intent:** choose the intended viewer emotion, timing authority
  (rhythm-, melody- or story-led), dominant sound and supporting sounds.
  Design how the dominant role changes between scenes and why.
- **Track coverage:** explicitly decide the role of narration, original
  dialogue, other original/location sound, BGM (each cue/phrase), ambience,
  SFX and intentional silence. For each scene, mark each role as used,
  carried through, deliberately omitted/muted, or unavailable, with a specific
  reason for material choices. Combined camera speech/ambience may remain one
  physical stream; distinguish their intended roles without inventing stems.
  Silence is an intentional mix state, not a required separate stream.
- **Sound events:** for used sounds, decide the source or selection criteria,
  scene-relative entry/exit, meaningful internal cues, foreground/support
  priority, gain trajectory and relationship to overlapping sounds (e.g.
  duck, sustain, bridge, contrast, or leave space). Where timing is not yet
  resolved, state the cue and bind it to measured time before mix acceptance.
  Use measured source timing rather than inventing offsets.
- **Evidence and taste:** compare an appropriate alternative at a consequential
  audio moment (e.g. different phrase, original sound only, a different
  balance or intentional pause). Audition the combined audio and picture
  where accessible. Prefer the treatment that serves the story; no mandatory
  sound, effect, track count, music change or numeric loudness target.

Keep this design in the existing `video.md`: root `instruction-sound` for
shared soundtrack policy, scene `instruction-sound` for the seven-role
coverage and sound hierarchy, and affected stream `instruction-sound` for
material event, transition and mix reasons. Draft the scene decisions before
applying sound edits; refine them against the actual authored trims, timing
and gain. For example (illustrative reasoning, not executable mix controls):

```md
## Discovery
instruction-sound:"Emotion: quiet surprise; story-led, dialogue leads. Narration: omitted to leave room for reaction; dialogue: retain original remark; original sound: retain footsteps after remark; BGM: carry instrumental bed, dip during words then recover on reveal; ambience: use camera room tone, no added layer; SFX: omit, genuine reaction is stronger; silence: no full mute, brief music pause before reveal."
```

Use native audio/video leaves and gain envelopes for actual sound. Do not
create a second timeline, a new mandatory design sidecar or dummy silent
tracks. `markcut timeline video.md` exposes the authored scene/stream
decisions; `markcut inspect video.md --audio` supplies the actual multi-track
JSON/SVG evidence. The SVG is derived inspection, not an editable design.
Reconcile sound events with actual placement, overlap, trim and gain; remap
after picture timing changes.

## Music-first or story-first

Choose the timing authority per section, before choosing the bed:

- **Rhythm-led** (hook, montage, travel reveal): select an evolving rhythmic phrase, then use measured percussion, instrumental and vocal onsets as cut candidates. Vary shot holds; repeating the same beat pattern creates fatigue. A deliberate music stop at a story accent, followed by ambience or a motivated restart, is an option; record it as intentional silence.
- **Melody-led** (reflection, scenic emotion, emotional payoff): choose the expressive phrase and cut to the evolving picture/emotion, not mechanically to BPM. Music may reinforce or deliberately contrast the picture; justify either choice.
- **Story-led** (dialogue, Chinese narration, meaningful location sound): preserve the spoken thought and reaction first. Choose a less competing bed, lower it around actual foreground activity, and let it recover between phrases without pumping. A track may move between rhythm-led verses and melody-led refrains; plan per section, not once per video.

Build a reusable project-owned music shortlist, not just a last-minute search.
Capture discovery links and reference-track IDs; look by scene (cafe, drive,
walk, holiday), emotion, genre and instrumentation, then follow related
playlists/creators to expand candidates. Audition audio alone and then against
the same representative hook and body; tag subjective first impressions,
rhythm/texture, phrase boundaries, vocal presence and usable ending. Waveform
and energy are screening clues, not proof of emotional fit. Prefer a verified,
licensed instrumental or authorized independent stems under speech; avoid
stacking a full mix with its instrumental (doubled accompaniment). Audition
authorized separated stems for artifacts and preserve source timing.
Record chosen/rejected candidates and usage/license scope separately; song
recognition, a social reference, an AI-generated track or a "royalty-free"
search result is not permission to reuse. Do not bypass DRM or copy tutorial
media into a production soundtrack.

When shortening or changing music, audition phrase boundaries and beat phase,
not just waveform amplitude. If a hard cut distracts, use a short overlap with
complementary gain envelopes: `markcut recipes show markcut:audio-phrase-crossfade`.
Avoid masking speech, double beats and unnecessary SFX. Preserve intentional
silence or a resolved musical tail at the ending.

For an abrupt change of mood or a motivated chapter transition, try the
distinct **SFX bridge**: `markcut recipes show markcut:audio-sfx-bridge`.
Fade out the outgoing phrase, leave a small gap before the incoming phrase,
and span that gap with a rising effect plus a whoosh or impact/downer.
Inspect the source effects' actual accent positions, align their audible peaks
to the outgoing music's end, then fine-tune the incoming music by ear.
For source peak P, trim S and intended scene accent T, place the effect at
`start = T - (P - S)` at 1x; change trim or scene timing if start would be negative.
A reverse rise plus whoosh can suit a softer handoff; an impact/downer can suit
a strong rhythm or energetic reveal. These are alternatives, not a requirement
on every scene. Compare to a plain crossfade, protect narration and check peaks.

Research provenance (XHS, 2026-12-11 UTC; verified source downloads, sampled
video frames and Worknode-local Chinese Whisper STT; timestamps approximate):

- [Jsn摄影笔记](https://www.xiaohongshu.com/explore/68da84e8000000001202238a),
  286.465s: 00:38–00:53 rhythm drives pictures; 01:10–02:10 rhythmic variation
  and voice/instrument accents; 02:13–02:25 intentional music stop; 03:11–03:43
  melody expresses emotion without forced beat cuts; 03:52–04:10 emotional fit
  or contrast; 04:13–04:39 select rhythm or melody first. Author reply confirms
  story/voice-led editing can follow content instead of the music.
- [人类行为设计师-小周](https://www.xiaohongshu.com/explore/68a67b8d000000001d01ba77),
  378.985s: 00:16–01:25 scene/mood search, recognition and audio-only audition;
  01:26–03:02 save reference links, related creators and playlists; 03:02–03:39
  instrumental variants and vocal/bed balance; 03:39–04:39 instrumentation,
  waveform screening and instrumental availability; 04:39–05:31 personal mood
  tags and pre-collected music library. License verification, stem separation
  limits and avoiding duplicate accompaniment are Markcut engineering safeguards.
- [芝士蛋糕](https://www.xiaohongshu.com/explore/6adc400d000000002a03978a),
  62.716s: 00:12–00:17 fades and slight music gap; 00:17–00:28 reverse rise,
  whoosh and peak alignment at outgoing music end; 00:31–00:48 example;
  00:48–00:55 alternate reverse rise + Inbound Hit Downer (screen label).
  The ASR misrecognized some effect names; screen labels resolve them. Ignore
  hallucinated speech in music-only tails. Plain crossfade and concrete recipe
  gain/placement values are Markcut adaptations, not claimed source settings.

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

Review the mandatory scene/track coverage against the executable timeline
and decoded multi-track evidence. Reject missing design decisions, unexplained
unused roles, unjustified blanket BGM, known speech masking, gratuitous SFX,
flat or mismatched emotional progression when materially harmful, and
differences between intended and actual sound. Identify the scene/time,
observed evidence and requested correction; a technically clean mix alone is
not an artistic pass. A justified restrained or silent treatment can win.
Do not claim subjective listening or A/B preference when audible playback is
unavailable; label it UNVERIFIED.
