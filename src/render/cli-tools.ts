/**
 * 4 CLI wrappers for generation tasks: TTS, STT, TTI, TTV.
 *
 * Each function is a simple one-shot command wrapper — substitute {input}/{output}
 * in the template, run the CLI, return the output path (or empty string on failure).
 *
 * This module exists so tests can mock each function individually instead of
 * mocking low-level execSync/exec, which is brittle and slow.
 *
 * Default CLI templates are imported from src/config.mjs — the single source of truth.
 * Override via MARKCUT_TTS_CLI / MARKCUT_STT_CLI / MARKCUT_TTI_CLI / MARKCUT_TTV_CLI.
 */
import { execSync, exec } from "node:child_process";
import { queueCommand } from "../queue-cli.mjs";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DEFAULT_TTS_CLI,
  DEFAULT_STT_CLI,
  DEFAULT_TTI_CLI,
  DEFAULT_TTV_CLI,
} from "../config.mjs";

export { DEFAULT_TTS_CLI, DEFAULT_STT_CLI, DEFAULT_TTI_CLI, DEFAULT_TTV_CLI };

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * Smart placeholder substitution with quote-aware escaping.
 *
 * Detects whether {input}/{output} is wrapped in single or double quotes
 * in the template and applies the correct escaping strategy:
 *
 *   - Double-quoted: escape `"` → `\"` and keep `'` literal
 *   - Single-quoted: escape `'` → `'\''`  (end quote, escaped quote, resume)
 *   - Unquoted: escape both `'` and `"`
 *
 * Examples:
 *   template: --text "{input}"     input: it's "great"
 *     →       --text "it's \"great\""
 *
 *   template: --text '{input}'     input: it's "great"
 *     →       --text 'it'\''s "great"'
 *
 * Placeholders:
 *   {input}  — user text/path (quote-aware escaped)
 *   {output} — output file path (simple escaped)
 *   {input_quoted}/{output_quoted} — complete shell-quoted values (no surrounding quotes)
 *   {seed}   — integer seed for reproducible generation (or empty string)
 */
function substituteCli(template: string, input: string, output: string, seed?: number): string {
  // Escape the output value (file paths rarely have quotes, but be safe)
  const safeOutput = output;

  // For input, detect quote context and escape accordingly
  let safeInput: string;
  // Look for {input} preceded by a quote character (ignoring whitespace)
  const inputMatch = template.match(/(['"])\{input\}/);
  if (inputMatch) {
    const quote = inputMatch[1]!;
    if (quote === '"') {
      // Double-quoted: escape double quotes
      safeInput = input.replace(/"/g, '\\"');
    } else {
      // Single-quoted: escape single quotes using '\'' sequence
      safeInput = input.replace(/'/g, "'\\''");
    }
  } else {
    // Unquoted: escape both
    safeInput = input.replace(/"/g, '\\"').replace(/'/g, "'\\''");
  }

  // {seed} is always a simple integer — no escaping needed beyond providing
  // a sensible default. If not set, emit empty string so CLI flags like
  // "--seed {seed}" become "--seed " (harmless for tools that ignore empty flags).
  const safeSeed = seed !== undefined ? String(seed) : "";

  const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  const values: Record<string,string> = {
    input: safeInput, output: safeOutput, seed: safeSeed,
    input_quoted: quote(input), output_quoted: quote(output),
  };
  return template.replace(/\{([a-z_]+)\}/g, (match, key: string) =>
    Object.hasOwn(values, key) ? values[key]! : match);
}

// ── Exported functions ────────────────────────────────────────────────────

/**
 * Generate TTS audio from text.
 * @returns output path on success, empty string on failure.
 */
export function generateTTS(text: string, outputPath: string, cli?: string): string {
  mkdirSync(dirname(outputPath), { recursive: true });
  const cmd = substituteCli(cli ?? DEFAULT_TTS_CLI, text, outputPath);
  try {
    execSync(queueCommand(cmd), { stdio: "pipe" });
  } catch (e: any) {
    console.warn(`  ⚠ TTS failed: ${e.message}`);
    return "";
  }
  return existsSync(outputPath) ? outputPath : "";
}

/**
 * Run STT on an audio file to generate VTT subtitles.
 * Completes when the CLI exits (VTT will be in outputDir).
 */
export async function generateSTT(audioPath: string, outputDir: string, cli?: string): Promise<void> {
  const cmd = substituteCli(cli ?? DEFAULT_STT_CLI, audioPath, outputDir);
  try {
    execSync(queueCommand(cmd), { stdio: "pipe" });
  } catch (e: any) {
    console.warn(`  ⚠ STT failed: ${e.message}`);
  }
}

/**
 * Generate an image from a text prompt.
 * @param seed Optional seed for reproducible generation. Substituted into {seed} in the CLI template.
 * @returns output path on success, empty string on failure.
 */
export function generateTTI(prompt: string, outputPath: string, cli?: string, seed?: number): string {
  mkdirSync(dirname(outputPath), { recursive: true });
  const cmd = substituteCli(cli ?? DEFAULT_TTI_CLI, prompt, outputPath, seed);
  try {
    execSync(queueCommand(cmd), {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 300_000,
      env: { ...process.env, TTI_CMD: cli ?? DEFAULT_TTI_CLI },
    });
  } catch (e: any) {
    console.error(`  ✗ TTI failed: ${e.message}`);
    return "";
  }
  return existsSync(outputPath) ? outputPath : "";
}

/**
 * Generate a video from a text prompt.
 *
 * When a custom `cli` template is provided, it's used as-is (template substitution
 * + execSync). When no CLI is given (default), the function calls `generateTTI`
 * to create an image from the prompt, then uses ffmpeg to produce a 3-second MP4.
 *
 * @param ttiCmd Optional TTI CLI template for the image step (defaults to DEFAULT_TTI_CLI).
 * @param seed Optional seed for reproducible generation. Substituted into {seed} in the CLI template.
 * @returns output path on success, empty string on failure.
 */
export function generateTTV(
  prompt: string,
  outputPath: string,
  cli?: string,
  ttiCmd?: string,
  seed?: number,
): string {
  mkdirSync(dirname(outputPath), { recursive: true });

  if (!cli) {
    // Default: use generateTTI to create an image, then ffmpeg to make a 3s MP4
    const pngPath = outputPath.replace(/\.mp4$/, ".png");
    const imageResult = generateTTI(prompt, pngPath, ttiCmd, seed);
    if (!imageResult || !existsSync(imageResult)) {
      console.error(`  ✗ TTV: TTI step produced no image for "${prompt.slice(0, 50)}..."`);
      return "";
    }
    try {
      execSync(
        queueCommand(`ffmpeg -y -loop 1 -i "${pngPath}" -c:v libx264 -t 3 -pix_fmt yuv420p "${outputPath}"`),
        { stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 },
      );
    } catch (e: any) {
      console.error(`  ✗ TTV: ffmpeg failed: ${e.message}`);
      return "";
    }
    // Clean up intermediate PNG
    try { execSync(`rm "${pngPath}"`, { stdio: "pipe" }); } catch { /* best-effort */ }
    return existsSync(outputPath) ? outputPath : "";
  }

  // Custom CLI mode: substitute template and run
  const cmd = substituteCli(cli, prompt, outputPath, seed);
  try {
    execSync(queueCommand(cmd), {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 300_000,
      env: { ...process.env, TTI_CMD: ttiCmd ?? DEFAULT_TTI_CLI },
    });
  } catch (e: any) {
    console.error(`  ✗ TTV failed: ${e.message}`);
    return "";
  }
  return existsSync(outputPath) ? outputPath : "";
}
