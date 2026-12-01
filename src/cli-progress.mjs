// A callback is a trusted caller-supplied argv template, never a shell or a log.
import {spawn} from "node:child_process";

export function logMode(argv) {
  const i = argv.indexOf("--log");
  if (i < 0) return null;
  let template;
  try { template = JSON.parse(argv[i+1]); } catch {}
  if (!Array.isArray(template) || !template.length ||
      template.some(arg => typeof arg !== "string" || arg.includes("\0")) ||
      !template[0] || /\{(?:phase|message|completed|total)\}/.test(template[0]))
    throw Error("--log requires a JSON argv command template with a fixed executable");
  return template;
}

export function progressReporter(template) {
  let active = 0;
  return (phase, message, counts = {}) => {
    if (!template || active >= 16) return;
    const values = {phase, message, completed: counts.completed ?? "", total: counts.total ?? ""};
    const argv = template.map(arg => arg.replace(/\{(phase|message|completed|total)\}/g,
      (_, key) => String(values[key])));
    try {
      const child = spawn(argv[0], argv.slice(1), {stdio:"ignore"});
      active++;
      child.once("close", () => active--);
      child.once("error", () => {});
      child.unref();
    } catch {} // Reporting must never fail the media command.
  };
}

// Default rendering progress is bounded independent of video length. Emit only
// the highest newly crossed quarter when Remotion skips frame numbers. The
// actual render completion is reported by the caller after successful encoding.
export function renderMilestones(report, verbose = false) {
  let lastFrame = -1;
  let lastQuarter = 0;
  return (completed, total) => {
    if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) ||
        total <= 0 || completed < 0 || completed > total || completed <= lastFrame) return;
    lastFrame = completed;
    if (verbose) {
      report("render", `Rendered ${completed}/${total} frames`, {completed,total});
      return;
    }
    const quarter = Math.min(3, Math.floor(completed / total * 4));
    if (quarter <= lastQuarter || completed === total) return;
    lastQuarter = quarter;
    report("render", `Rendering ${Math.floor(completed / total * 100)}%`, {completed,total});
  };
}
