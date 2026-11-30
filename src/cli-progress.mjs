// Progress is a small transport-neutral JSONL protocol. Diagnostic stderr
// and the existing stdout result contract remain unchanged.
export function logMode(argv) {
  const i = argv.indexOf("--log");
  if (i < 0) return "text";
  const mode = argv[i+1];
  if (!["text","jsonl"].includes(mode)) throw Error("--log requires text or jsonl");
  return mode;
}
export function progressReporter(mode) {
  return (phase, message, counts = {}) => {
    if (mode === "jsonl") process.stderr.write(JSON.stringify({type:"progress", phase, message, ...counts})+"\n");
  };
}
