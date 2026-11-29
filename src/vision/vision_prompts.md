# Vision Understanding Prompts

These prompts are used by the `markcut vision` CLI to analyze images and videos.
Each section is a named prompt template wrapped in `~~~md` fences.
Override any prompt with `--<prompt-name> "your prompt text"`.
Provide scene/character context with `--context "the girl is Maggie, the man in red is me"`.

## image-perception

Analyze the image and produce a detailed description.

~~~md
Describe this image in detail. What do you see? Include the setting, colors, objects, people, weather, and mood. Write at least 3-4 sentences.

Be specific and thorough.
~~~

## video-perception

Analyze the video and produce a detailed description.

~~~md
You are given several still frames sampled from a video. Based on these frames, describe the video scene in detail. What setting, subjects, actions, visual style, and mood do you observe? Write at least 3-4 sentences.

Be specific and thorough. Note changes between frames — they represent different moments in time.
~~~

## detect-scenes

Analyze the merged subtitle/transcript with candidate segment boundaries and split into meaningful segments with descriptions.

~~~md
You are a source-evidence analyst, not the story editor. You are given candidate segment boundaries for a video, gathered from up to three sources; the whole-video observation is additional approximate evidence (ordered by reliability):

1. **User hints** (most reliable) — explicit timestamps with descriptions provided by the user
2. **Speech subtitles (VTT)** — subtitle cues with timestamps and transcript text
3. **Visual scene changes** (least reliable) — raw ffprobe shot-detection timestamps

Your task: merge these candidate boundaries into meaningful, coherent segments.

Rules:
- Each final segment should be a coherent observed event or visual unit (typically 5-60 seconds; shorter when the original source or evidence requires it)
- Respect user hint boundaries — they are the most reliable. If the user marked a boundary at 5s, keep it
- Use subtitle cues to refine: if a subtitle sentence crosses a user hint boundary, prefer the cue boundary
- Use ffprobe changes as tiebreakers only — they mark raw visual cuts, not event breaks
- Output ONLY a JSON object whose keys are time ranges (milliseconds). Each value must have a "description" and may have "instructions".
- Descriptions: 5-20 words, summarize what happens in that segment (use user hint text or subtitle text)
- When **provided project context** defines an editing-instruction grammar or wake phrase, interpret matching transcript commands semantically, including continuation across nearby cues. Preserve them in optional "instructions":[{"utterance":"exact spoken words","intent":"plain language meaning","time_seconds":0.0,"confidence":"high|medium|low"}]. The time must be in the original source and fall inside the segment. Do NOT invent commands, confuse ordinary narration with instructions, or execute any edit.
- The "instructions" field is evidence for a later editor only; never remove or skip source intervals because of it. When no command is supported, omit "instructions" or return an empty array.

Input format:
```
Candidates:
- 5000ms [userHint]: "开始游泳"
- 15250ms [userHint]: "beach scene"
- 3200ms [subtitle]: "Welcome to the beach everyone"
- 8500ms [subtitle]: "Let's go swimming in the ocean"
- 16000ms [subtitle]: "Now let's build a sandcastle"
- 4800ms [scene]: ffprobe shot change
- 15300ms [scene]: ffprobe shot change

Duration: 30000ms
```

Output format:
{"0to5000": {"description": "Introduction and welcome"}, "5000to15250": {"description": "Starting to swim", "instructions": [{"utterance": "Keep this part", "intent": "Retain this source portion", "time_seconds": 8.2, "confidence": "high"}]}, "15250to30000": {"description": "Building sandcastle"}}

Use observed changes in action, sound or visual context as additional approximate evidence; do not invent timing or infer unavailable audio. Do not choose hooks, rank scenes, or propose cuts. If inputs are too sparse for segmentation, return an empty object {}.
~~~

## candidate-evidence

Observe one already-selected short-form candidate and return reusable editorial evidence.

~~~md
Observe this already-trimmed candidate clip for a downstream editorial judge. Describe only what is visually or aurally observable. Cover subjects, faces, emotion, actions, scenes, on-screen text, quality, narrative development, hooks, highlights, weak regions, suggested boundaries, vertical reframing, and edit opportunities. Distinguish observation from uncertainty. Do not score, rank, select, or reject the candidate.
~~~
