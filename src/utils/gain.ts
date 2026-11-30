/** Linear amplitude multiplier, in clip-local presentation seconds. */
export type Gain = number | [number, number][];

export function validGain(gain: unknown): gain is Gain {
  const amplitude = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 4;
  if (amplitude(gain)) return true;
  if (!Array.isArray(gain) || gain.length === 0) return false;
  let previous = -1;
  for (const p of gain) {
    if (!Array.isArray(p) || p.length !== 2 ||
        typeof p[0] !== "number" || !Number.isFinite(p[0]) ||
        p[0] < 0 || p[0] <= previous || !amplitude(p[1])) return false;
    previous = p[0];
  }
  return true;
}

export function gainAt(gain: Gain | undefined, seconds: number): number {
  if (gain === undefined) return 1;
  if (typeof gain === "number") return gain;
  if (seconds <= gain[0]![0]) return gain[0]![1];
  for (let i = 1; i < gain.length; i++) {
    const a = gain[i-1]!, b = gain[i]!;
    if (seconds <= b[0]) return a[1] + (b[1]-a[1]) * (seconds-a[0])/(b[0]-a[0]);
  }
  return gain[gain.length-1]![1];
}

/** Remotion's volume callback receives the media's presentation frame. */
export function streamVolume(volume: number, gain: Gain | undefined, fps: number) {
  return Array.isArray(gain)
    ? (frame: number) => volume * gainAt(gain, frame / fps)
    : volume * gainAt(gain, 0);
}
