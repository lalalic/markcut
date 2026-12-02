#!/usr/bin/env node
import { logMode, progressReporter } from "../cli-progress.mjs";
/**
 * `markcut vision <folder>` — Vision understanding CLI.
 *
 * Two modes:
 *
 *   1. **Metadata** (default): Extract media metadata (dimensions, created,
 *      GPS, duration) into metadata.json. No AI, no normalization.
 *
 *   2. **Label + full pipeline** (`--label`):
 *      a) Extract metadata into metadata.json (if not already done)
 *      b) Build a preview video JSON from metadata (root.children ordered
 *         by created time), open label preview server, let the user
 *         annotate each scene, save user hints into metadata.json, wait close
 *      c) Normalize media to token-efficient sizes
 *      d) Image perception: ITT with userHint injected into prompts
 *      e) Video perception: VTT (overall description) + STT → VTT subtitles
 *         → segment (by userHint boundaries + VTT cues, or by vision)
 *         → run agent CLI on each segment clip
 *      f) Save complete metadata.json with metadata + userHint + perception
 *
 * Options:
 *   --label            Open label preview → then continue with full AI pipeline
 *   --prompts-file <path> Path to prompts markdown file (default: vision_prompts.md)
 *   --vtt-sample-interval <n> Sample one video frame every N seconds (default: 5)
  --vtt <template>   Video-to-text CLI, accepts {input}, {prompt_quoted}, {sample_interval}
  --itt <template>   Image-to-text CLI, accepts {input} and {prompt_quoted}
  --agent <template> Semantic segmentation Agent CLI
 *   --context "text"   Factual source context only (max 500 characters)
 *   --pick <files>     Comma-separated filenames to process
 *   --skip-stt         Skip speech-to-text for videos
 *   --dry-run          Show what would be processed without running AI
 *   --show-prompts     Print the prompts file and exit
 *   --help             Show this help
 *
 * Prompt overrides:
 *   --<prompt-name> "text"  Override any prompt template from vision_prompts.md
 *   Use `--candidate-evidence "..."` in candidate mode to replace only the domain
 *   instructions; the machine-readable JSON envelope remains fixed.
 */

import { exec, execSync, spawn } from "node:child_process";
import { queueCommand } from "../queue-cli.mjs";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, renameSync, rmSync, mkdtempSync,
} from "node:fs";
import { join, resolve, dirname, basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_EXTS, VIDEO_EXTS,
  DEFAULT_ITT_CLI, DEFAULT_VTT_SAMPLE_INTERVAL, DEFAULT_VTT_CLI, DEFAULT_STT_CLI, DEFAULT_AGENT_CLI, PROFILE_CACHE_KEY, PROFILE_PATH, VISION_QUEUE,
} from "../config.mjs";
import {spatialSourceFingerprint} from "./source-fingerprint.mjs";
import {inputQuality,scaleFilter,qualityCacheKey,videoCrf,imageQ,qualityReceipt} from "./input-quality.mjs";
import { runCandidateVision } from "./candidate.mjs";
import { instructionOptions,boundedInstruction,applyInstructions,inferenceFailure } from "./prompt-scope.mjs";
import { orientationInstructions, correctOrientations } from "./orientation.mjs";
import { extractProfileArgument, readProfile } from "../cli-profile.mjs";

// ── Paths ─────────────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ── Constants ─────────────────────────────────────────────────────────────

const PROMPTS_FILE = join(__dirname, "vision_prompts.md");
const visionProfile = PROFILE_PATH ? basename(PROFILE_PATH, ".json") : null;

// ── Helpers ───────────────────────────────────────────────────────────────

function emitInfo(msg) { console.error(msg); }
function emitSuccess(msg) { console.error(`✅ ${msg}`); }
function emitWarn(msg) { console.error(`⚠️  ${msg}`); }
function emitError(msg) { console.error(`❌ ${msg}`); }

function run(cmd, opts = {}) {
  // Zero timeout disables the default queue deadline as well as execSync's.
  const queueOptions = { queue: opts.timeout === 0 ? "media-ai" : "media-local", ...(opts.timeout !== undefined ? { timeoutMs: opts.timeout } : {}) };
  return execSync(queueCommand(cmd, process.env, queueOptions), {
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 300_000,
    ...opts,
  });
}

// Do not block the event loop while independent provider requests are queued.
function runInference(cmd, {timeout = 0, queue = "media-ai", operation} = {}) {
  const direct = VISION_QUEUE[operation]==="direct" ||
    process.env.MARKCUT_QUEUE_ENABLED==="0" || process.env.MARKCUT_QUEUE_ACTIVE==="1";
  const command = direct ? cmd : queueCommand(cmd, process.env, {queue, timeoutMs: timeout});
  return new Promise((resolve, reject) => {
    exec(command, {encoding:"utf8",timeout:direct?timeout:0,maxBuffer:8*1024*1024}, (error, stdout, stderr) => {
      if (error) reject(inferenceFailure(operation,error,stderr)); else resolve(stdout);
    });
  });
}

async function timed(timings, key, operation) {
  const start = performance.now();
  try { return await operation(); }
  finally { timings[key] = Math.round((performance.now()-start)/1000*100)/100; }
}

function fileFingerprint(filePath) {
  try {
    const s = statSync(filePath);
    return `${s.mtimeMs}:${s.size}`;
  } catch { return "0:0"; }
}

function perceptionCacheKey(filePath, actualCmd, type) {
  const parts = type==="stt" ? {file:fileFingerprint(filePath),type,cmd:actualCmd} : {file:spatialSourceFingerprint(filePath),name:basename(filePath),type,cmd:actualCmd};
  return createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

function loadMetadata(folder) {
  const path = join(folder, "metadata.json");
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8"));
    // Metadata keys are exact source filenames, including their extensions.
    // Re-key any existing basename-only data when there is one unambiguous match.
    const media = [...scanMedia(folder).images, ...scanMedia(folder).videos];
    const byStem = new Map();
    for (const source of media) {
      const stem = basename(source, extname(source));
      byStem.set(stem, [...(byStem.get(stem) || []), basename(source)]);
    }
    for (const [stem, names] of byStem) {
      if (Object.hasOwn(raw, stem)) {
        if (names.length === 1 && !Object.hasOwn(raw, names[0])) raw[names[0]] = raw[stem];
        // A stem-only entry is ambiguous when both photo.jpg and photo.mp4 exist.
        delete raw[stem];
      }
    }
    const files = new Set(media.map(source => basename(source)));
    for (const name of Object.keys(raw)) if (!files.has(name)) delete raw[name];
    const cacheMap = {};
    for (const [key, entry] of Object.entries(raw)) {
      if (entry._cache && entry.perception?.desc) {
        cacheMap[entry._cache] = entry.perception || {};
      }
    }
    return { results: raw, cacheMap };
  } catch {
    return { results: {}, cacheMap: {} };
  }
}

function shQuote(s) {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function loadPrompts(filePath) {
  const prompts = new Map();
  if (!existsSync(filePath)) {
    emitWarn(`Prompts file not found: ${filePath}`);
    return prompts;
  }
  const content = readFileSync(filePath, "utf-8");
  const sectionRe = /^##\s+(\S[\w-]*)\s*\n[\s\S]*?^~~~md\n([\s\S]*?)~~~\s*$/gm;
  let match;
  while ((match = sectionRe.exec(content)) !== null) {
    const name = match[1].trim();
    const template = match[2].trim();
    if (name && template) prompts.set(name, template);
  }
  return prompts;
}

function substituteTemplate(tmpl, vars) {
  return tmpl.replace(/\{([a-z_]+)\}/g, (match,key)=>Object.hasOwn(vars,key) ? String(vars[key]) : match);
}

function getPrompt(prompts, name) {
  const p = prompts.get(name);
  if (!p) throw new Error(`Missing prompt: "${name}" — check vision_prompts.md`);
  return p;
}

// ── Media Scanning ────────────────────────────────────────────────────────

function scanMedia(folder) {
  const images = [];
  const videos = [];
  const all = readdirSync(folder).sort();
  for (const name of all) {
    const full = join(folder, name);
    const stat = statSync(full);
    if (!stat.isFile()) continue;
    const ext = extname(name).toLowerCase();
    if (IMAGE_EXTS.has(ext)) images.push(full);
    else if (VIDEO_EXTS.has(ext)) videos.push(full);
  }
  return { images, videos };
}

// ── Metadata Extraction ───────────────────────────────────────────────────

function extractMetadata(filePath) {
  let width = 0, height = 0, created = null, duration = null;
  let location = null;

  // Try exiftool first
  try {
    const cmd = `exiftool -json ${shQuote(filePath)} 2>/dev/null`;
    const out = run(cmd, { timeout: 30_000 });
    const items = JSON.parse(out);
    if (items && items.length > 0) {
      const tag = items[0];
      width = parseInt(tag.ImageWidth || tag.ExifImageWidth || tag.Width || 0, 10);
      height = parseInt(tag.ImageHeight || tag.ExifImageHeight || tag.Height || 0, 10);
      const dateStr = tag.CreateDate || tag.DateTimeOriginal || tag.MediaCreateDate || "";
      if (dateStr) {
        const parts = dateStr.split(" ");
        const datePart = (parts[0] || "").replace(/:/g, "-");
        const timePart = parts[1] || "";
        created = datePart + (timePart ? "T" + timePart + "Z" : "Z");
      }
      if (tag.Duration) {
        const dur = parseFloat(tag.Duration);
        if (!isNaN(dur)) duration = dur;
      }
      let lat = null, lng = null;
      const iso = tag["QuickTime:ISO6709"] || tag["com.apple.quicktime.location.ISO6709"] || "";
      if (iso) {
        const gps = parseISO6709(iso);
        if (gps) { lat = gps.lat; lng = gps.lng; }
      }
      if (lat == null || lng == null) {
        lat = tryParseGPS(tag.GPSLatitude, tag.GPSLatitudeRef);
        lng = tryParseGPS(tag.GPSLongitude, tag.GPSLongitudeRef);
      }
      if (lat == null || lng == null) {
        lat = parseFloat(tag.GPSLatitude || "");
        lng = parseFloat(tag.GPSLongitude || "");
        if (!isNaN(lat) && (tag.GPSLatitudeRef === "S" || tag.GPSLatitudeRef === "South")) lat = -lat;
        if (!isNaN(lng) && (tag.GPSLongitudeRef === "W" || tag.GPSLongitudeRef === "West")) lng = -lng;
      }
      if (!isNaN(lat) && !isNaN(lng)) {
        location = { lat, lng, place: null };
      }
    }
  } catch { /* fall through */ }

  // Always probe videos for their precise duration. ExifTool's formatted
  // Duration can be "0:01:16" or "1 min 16 sec", which parseFloat misreads
  // as 0 or 1 even when it has already reported valid width/height.
  if (!width || !height || VIDEO_EXTS.has(extname(filePath).toLowerCase())) {
    try {
      const probe = JSON.parse(run(
        `ffprobe -v quiet -print_format json -show_format -show_streams ${shQuote(filePath)}`,
      ));
      const streams = probe.streams || [];
      const format = probe.format || {};
      const videoStream = streams.find((s) => s.codec_type === "video") || {};
      width = width || videoStream.width || 0;
      height = height || videoStream.height || 0;
      const probedDuration = Number(format.duration);
      if (Number.isFinite(probedDuration) && probedDuration > 0) duration = probedDuration;
      created = created || format.tags?.creation_time || videoStream.tags?.creation_time || null;
      if (!location && format.tags) {
        const iso = format.tags["com.apple.quicktime.location.ISO6709"] || "";
        if (iso) { const gps = parseISO6709(iso); if (gps) location = gps; }
      }
      if (!location && format.tags) {
        const glat = parseFloat(format.tags.GPSLatitude || format.tags["location.lat"] || format.tags.lat || "");
        const glng = parseFloat(format.tags.GPSLongitude || format.tags["location.lng"] || format.tags.lng || "");
        if (!isNaN(glat) && !isNaN(glng)) {
          let lat = glat, lng = glng;
          if (format.tags.GPSLatitudeRef === "S" || format.tags.GPSLatitudeRef === "South") lat = -lat;
          if (format.tags.GPSLongitudeRef === "W" || format.tags.GPSLongitudeRef === "West") lng = -lng;
          location = { lat, lng, place: null };
        }
      }
    } catch { emitWarn(`ffprobe also failed on: ${filePath}`); }
  }
  return { width, height, created, location, duration };
}

function parseISO6709(str) {
  const m = str.match(/^([+-]\d+\.?\d*)([+-]\d+\.?\d*)/);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  if (isNaN(lat) || isNaN(lng)) return null;
  return { lat, lng, place: null };
}

function tryParseGPS(val, ref) {
  if (!val) return null;
  const s = String(val).trim();
  let dec = NaN;
  let negative = false;
  const hemiMatch = s.match(/[NSnsEeWw]\s*$/);
  if (hemiMatch) {
    const h = hemiMatch[0].toUpperCase();
    if (h === "S" || h === "W") negative = true;
  }
  const direct = parseFloat(s);
  if (!isNaN(direct) && s.indexOf("deg") === -1) {
    dec = direct;
  } else {
    const dms = s.match(/([+-]?\d+(?:\.\d+)?)\s*deg\s*(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)/);
    if (dms) { dec = parseFloat(dms[1]) + parseFloat(dms[2]) / 60 + parseFloat(dms[3]) / 3600; }
  }
  if (!isNaN(dec)) {
    if (ref) {
      if (ref === "S" || ref === "South" || ref === "W" || ref === "West" || ref.startsWith("-")) dec = -dec;
    } else if (negative) { dec = -dec; }
    return dec;
  }
  return null;
}

// ── Media Normalization ───────────────────────────────────────────────────

// Quality- and content-addressed proxies: a higher quality request can never
// silently resolve to a previous low-resolution or pre-rotation file.
function proxyName(source,kind,quality,ext){
  const dim=quality[kind]??'original';
  const digest=spatialSourceFingerprint(source).slice(7,23);
  return basename(source)+'_q2_'+quality.name+'_'+dim+'_'+digest+ext;
}
function normalizeImage(srcPath, normDir, quality = inputQuality()) {
  const outPath=join(normDir,proxyName(srcPath,'image',quality,'.jpg'));
  if(existsSync(outPath))return outPath;
  const temp=outPath+'.'+process.pid+'.tmp.jpg';
  try{
    run(`ffmpeg -y -i ${shQuote(srcPath)} -map_metadata -1 -vf ${shQuote(scaleFilter(quality.image))} -q:v ${imageQ(quality)} -update 1 ${shQuote(temp)}`);
    renameSync(temp,outPath);return outPath;
  }catch(e){emitWarn(`Failed to normalize image ${basename(srcPath)}`);return srcPath;}
  finally{rmSync(temp,{force:true});}
}

function normalizeVideo(srcPath, normDir, duration, quality = inputQuality()) {
  const totalDur=duration||getVideoDuration(srcPath),timeHint='full';
  const outPath=join(normDir,proxyName(srcPath,'video',quality,'_full.mp4'));
  if(existsSync(outPath)){
    const cachedDuration=getVideoDuration(outPath);
    if(cachedDuration>0&&Math.abs(cachedDuration-totalDur)<0.5)
      return {path:outPath,trimmedDuration:totalDur,timeHint};
    rmSync(outPath,{force:true});
  }
  const filter=scaleFilter(quality.video)+",pad='ceil(iw/2)*2':'ceil(ih/2)*2':-1:-1";
  const temp=outPath+'.'+process.pid+'.tmp.mp4';
  try{
    run(`ffmpeg -y -i ${shQuote(srcPath)} -map_metadata -1 -map_chapters -1 -vf ${shQuote(filter)} -c:v libx264 -preset fast -crf ${videoCrf(quality)} -c:a aac -b:a 64k -movflags +faststart ${shQuote(temp)}`,{timeout:600_000});
    if(Math.abs(getVideoDuration(temp)-totalDur)>=0.5)throw Error('Proxy duration mismatch');
    renameSync(temp,outPath);
    return {path:outPath,trimmedDuration:totalDur,timeHint};
  }catch(e){emitWarn(`Failed to normalize video ${basename(srcPath)}`);return {path:srcPath,trimmedDuration:totalDur,timeHint};}
  finally{rmSync(temp,{force:true});}
}

function getVideoDuration(filePath) {
  try { return parseFloat(run(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 ${shQuote(filePath)}`).trim()) || 0; }
  catch { return 0; }
}

function getVideoFrameCount(filePath) {
  // Fast path: try nb_frames from container metadata (no decoding)
  try {
    const n = parseInt(run(`ffprobe -v error -select_streams v:0 -show_entries stream=nb_frames -of default=noprint_wrappers=1:nokey=1 ${shQuote(filePath)}`, { timeout: 15_000 }).trim(), 10);
    if (!isNaN(n) && n > 0) return n;
  } catch {}
  // Fallback: estimate from duration × fps (much faster than -count_frames)
  try {
    const dur = getVideoDuration(filePath);
    const fpsRaw = run(`ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of default=noprint_wrappers=1:nokey=1 ${shQuote(filePath)}`, { timeout: 15_000 }).trim();
    if (fpsRaw && dur > 0) {
      const parts = fpsRaw.split("/");
      const fps = parts.length === 2 ? parseInt(parts[0], 10) / parseInt(parts[1], 10) : parseFloat(fpsRaw);
      if (fps > 0) return Math.round(dur * fps);
    }
  } catch {}
  return 0;
}

/**
 * Detect visual scene changes using ffprobe's scene detection filter.
 * Returns an array of boundary timestamps in milliseconds.
 * Uses `select='gt(scene,THRESHOLD)'` to find shot boundaries.
 */
function detectSceneChanges(filePath, threshold = 0.3) {
  try {
    const cmd = `ffmpeg -i ${shQuote(filePath)} -vf "select='gt(scene,${threshold})',showinfo" -vsync vfr -f null - 2>&1`;
    const out = run(cmd, { timeout: 120_000 });
    const times = [];
    const re = /pts_time:(\d+\.?\d*)/g;
    let m;
    while ((m = re.exec(out)) !== null) {
      const t = parseFloat(m[1]);
      if (!isNaN(t) && t > 0) times.push(Math.round(t * 1000));
    }
    // Deduplicate within 500ms window
    const unique = [];
    for (const t of times.sort((a, b) => a - b)) {
      if (unique.length === 0 || t - unique[unique.length - 1] > 500) unique.push(t);
    }
    return unique;
  } catch { return []; }
}

// ── ITT / VTT / STT ───────────────────────────────────────────────────────

async function runITT(inputPaths, promptText, ittCli, quality = inputQuality()) {
  const paths = Array.isArray(inputPaths) ? inputPaths : [inputPaths];
  const tmpl = ittCli || DEFAULT_ITT_CLI;
  const inputStr = paths.map(p => `${shQuote(p)}`).join(" ");
  const cmd = substituteTemplate(tmpl, {
    input: inputStr, prompt: promptText, prompt_quoted: shQuote(promptText), input_quality: quality.name,
  });
  try {
    const text = (await runInference(cmd,{operation:"itt"})).trim();
    if (!text) throw new Error("Empty visual inference response");
    return text;
  } catch (e) {
    throw new Error("ITT failed for " + basename(paths[0]) + ": " + e.message);
  }
}

function extractVideoFrames(videoPath, intervalSeconds = DEFAULT_VTT_SAMPLE_INTERVAL, quality = inputQuality()) {
  const tmpDir = mkdtempSync(join(dirname(videoPath), ".vision-frames-"));
  let duration = getVideoDuration(videoPath);
  // If duration is unavailable (e.g. segmented clip without moov metadata), try adding genpts
  if (duration <= 0) {
    try { run(`ffprobe -v error -fflags +genpts -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 ${shQuote(videoPath)}`, { timeout: 30_000 }); }
    catch {}
    duration = getVideoDuration(videoPath);
  }
  const n = Math.max(5, Math.min(10, Math.ceil((duration || 5) / intervalSeconds)));
  const baseName = basename(videoPath, extname(videoPath));
  const framePattern = join(tmpDir, `${baseName}_%03d.jpg`);
  const fps = n / Math.max(duration || 5, 1);
  try { run(`ffmpeg -y -fflags +genpts -i ${shQuote(videoPath)} -vf ${shQuote(`fps=${fps},${scaleFilter(quality.video)}`)} -q:v ${imageQ(quality)} ${shQuote(framePattern)}`, { timeout: 120_000 }); }
  catch (e) { try { rmSync(tmpDir, { recursive: true, force: true }); } catch {} throw new Error(`Frame extraction failed: ${e.message}`); }
  const frames = readdirSync(tmpDir).filter((f) => f.startsWith(baseName) && f.endsWith(".jpg")).sort().map((f) => join(tmpDir, f));
  if (frames.length === 0) { try { rmSync(tmpDir, { recursive: true, force: true }); } catch {} throw new Error("No frames extracted from video"); }
  const timing = frames.map((frame, i) => ({ frame, seconds: ((i + 0.5) * Math.max(duration || 5, 1)) / frames.length }));
  return { frames, timing, cleanup: () => { try { rmSync(tmpDir, { recursive: true, force: true }); } catch {} } };
}

async function runVTT(videoPath, promptText, vttCli, ittCli, sampleInterval = DEFAULT_VTT_SAMPLE_INTERVAL, quality = inputQuality()) {
  if (vttCli) {
    const tryRun = async () => { const cmd = substituteTemplate(vttCli, {
      input: shQuote(videoPath), prompt: promptText, prompt_quoted: shQuote(promptText),
      sample_interval: String(sampleInterval), input_quality: quality.name, input_max_dimension: String(quality.video??"original"),
    }); return (await runInference(cmd,{operation:"vtt"})).trim(); };
    try { return await tryRun(); }
    catch (e) { throw new Error(`VTT failed for ${basename(videoPath)}: ${e.message}`); }
  }
  let extracted;
  try { extracted = extractVideoFrames(videoPath, sampleInterval, quality); }
  catch (e) { emitWarn(`  ${e.message}`); return ""; }
  const timingContext = extracted.timing
    .map((item, i) => `Frame ${i + 1}: approximately ${item.seconds.toFixed(1)}s`)
    .join("\n");
  const framePrompt = `${promptText}\n\nThe attached frames are ordered chronologically. Approximate timing:\n${timingContext}`;
  try { return await runITT(extracted.frames, framePrompt, ittCli, quality); }
  finally { extracted.cleanup(); }
}

// Persist successful whole-video observations independently of semantic output.
// A segmentation-only instruction change or failed segmentation must not re-infer pixels.
async function cachedVideoObservation(input,normDir,prompt,sampleInterval,quality){
 const identity={version:2,source:spatialSourceFingerprint(input),prompt,provider:DEFAULT_VTT_CLI||DEFAULT_ITT_CLI,profile:PROFILE_CACHE_KEY,sampleInterval,quality};
 const key=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
 const dir=join(normDir,'.vision-vtt-cache');mkdirSync(dir,{recursive:true,mode:0o700});
 const path=join(dir,key+'.json');
 if(existsSync(path)){
  const saved=JSON.parse(readFileSync(path,'utf8'));
  if(saved.key!==key||typeof saved.text!=='string'||!saved.text.trim())throw Error('Invalid whole-video observation cache');
  return saved.text;
 }
 const text=await runVTT(input,prompt,DEFAULT_VTT_CLI,DEFAULT_ITT_CLI,sampleInterval,quality);
 if(text.trim()){
  const tmp=path+'.'+process.pid+'.tmp';writeFileSync(tmp,JSON.stringify({key,text}),{mode:0o600});renameSync(tmp,path);
 }
 return text;
}

/**
 * Run the agent CLI on a single video clip with a vision prompt.
 * The agent CLI template supports {input} (clip path) and {prompt}.
 * Defaults to the ITT CLI (frame-based image perception).
 */
async function runAgent(clipPath, promptText, agentCli, sourceName = basename(clipPath)) {
  const tmpl = agentCli || DEFAULT_AGENT_CLI;
  // Always quote the prompt text to avoid shell injection from multi-line content
  const cmd = substituteTemplate(tmpl, { input: shQuote(clipPath), prompt: shQuote(promptText) });
  try { return (await runInference(cmd,{operation:"agent"})).trim(); }
  catch (e) { throw new Error("Semantic segmentation failed for " + sourceName + ": " + e.message); }
}

async function runSTT(videoPath, normDir, sttCli) {
  const base = basename(videoPath, extname(videoPath));
  const mediaDir = dirname(videoPath);
  const audioPath = join(normDir, `${base}_audio.mp3`);
  const vttPath = join(mediaDir, `${base}.vtt`);
  if (existsSync(vttPath)) return {subtitle:`${base}.vtt`,speechStatus:"supplied"}; // supplied transcript remains authoritative
  if (!sttCli) return {subtitle:null,speechStatus:"disabled"};
  const profileVtt = PROFILE_CACHE_KEY ? join(normDir, `${base}-${perceptionCacheKey(videoPath, sttCli, "stt")}.vtt`) : vttPath;
  const subtitlePath = PROFILE_CACHE_KEY ? `.normalized/${basename(profileVtt)}` : `${base}.vtt`;
  if (existsSync(profileVtt)) return {subtitle:subtitlePath,speechStatus:"transcribed"};

  try {
    const audioStreams = run(`ffprobe -v error -select_streams a:0 -show_entries stream=index -of csv=p=0 ${shQuote(videoPath)}`).trim();
    if (!audioStreams) return {subtitle:null,speechStatus:"no-audio"};
    run(`ffmpeg -y -i ${shQuote(videoPath)} -vn -acodec libmp3lame -q:a 2 ${shQuote(audioPath)}`, { timeout: 300_000 });
  }
  catch (e) { emitWarn(`Audio extraction failed for ${base}: ${e.message}`); return {subtitle:null,speechStatus:"failed"}; }

  const tmpl = sttCli || DEFAULT_STT_CLI;
  const cmd = substituteTemplate(tmpl, { input: audioPath, output: normDir, input_quoted: shQuote(audioPath), output_quoted: shQuote(normDir) });
  rmSync(join(normDir, `${base}_audio.vtt`), {force:true});
  try { await runInference(cmd, { timeout: 600_000, queue: "media-stt", operation: "stt" }); } catch (e) { emitWarn(`STT failed for ${base}: ${e.message}`); return {subtitle:null,speechStatus:"failed"}; }

  const whisperVtt = join(normDir, `${base}_audio.vtt`);
  if (existsSync(whisperVtt)) renameSync(whisperVtt, profileVtt);
  return existsSync(profileVtt) ? {subtitle:subtitlePath,speechStatus:"transcribed"} : {subtitle:null,speechStatus:"failed"};
}

function parseVTT(vttPath) {
  const cues = [];
  if (!existsSync(vttPath)) return cues;
  const content = readFileSync(vttPath, "utf-8");
  // Supports both HH:MM:SS.mmm and MM:SS.mmm formats
  const cueRe = /(\d{2}:)?\d{2}:\d{2}\.\d{3}\s*-->\s*(\d{2}:)?\d{2}:\d{2}\.\d{3}\s*\n([\s\S]*?)(?=\n\n|\n\d{2}:\d{2}|\s*$)/g;
  let match;
  while ((match = cueRe.exec(content)) !== null) {
    const raw = match[0];
    const parts = raw.split(/\s*-->\s*/);
    if (parts.length < 2) continue;
    const start = timeToSeconds(parts[0].trim());
    const end = timeToSeconds(parts[1].trim().split("\n")[0].trim());
    const text = parts[1].substring(parts[1].indexOf("\n") + 1).trim().replace(/\n/g, " ");
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

function timeToSeconds(ts) {
  const parts = ts.trim().split(":");
  if (parts.length === 3) {
    return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
  }
  // MM:SS.mmm (no hours)
  return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${s.toFixed(3).padStart(6, "0")}`;
}

function queryLLM(promptText) {
  const tmpDir = join(__dirname, ".tmp");
  mkdirSync(tmpDir, { recursive: true });
  const dummyPng = join(tmpDir, "_.png");
  if (!existsSync(dummyPng)) {
    writeFileSync(dummyPng, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  }
  const cmd = `uvx --from mlx-vlm mlx_vlm.generate --model mlx-community/Qwen2.5-VL-7B-Instruct-4bit --max-tokens 2048 --prompt ${shQuote(promptText)} --image ${shQuote(dummyPng)}`;
  try { return run(cmd, { timeout: 0 }).trim(); }
  catch (e) { emitWarn(`LLM query failed: ${e.message}`); return ""; }
}

// ── JSON parsing helpers ──────────────────────────────────────────────────

function looseJSONParse(text) {
  if (!text) return null;
  let s = text.trim();
  s = s.replace(/^(You are a helpful assistant[.\s]*)/i, "");
  s = s.replace(/<\|im_start\|>/g, "").replace(/<\|im_end\|>/g, "");
  s = s.replace(/<\|vision[^|]*\|>/g, "");
  s = s.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  const firstBrace = s.indexOf("{");
  const lastBrace = s.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) return null;
  let content = s.slice(firstBrace, lastBrace + 1);
  try { return JSON.parse(content); } catch { /* continue */ }
  content = content.replace(/\d+\.\s*(\{)/g, (m, brace) => brace);
  const innerBrace = content.indexOf("{", 1);
  const innerBraceEnd = content.lastIndexOf("}");
  if (innerBrace > 0 && innerBraceEnd > innerBrace) {
    const inner = content.slice(innerBrace, innerBraceEnd + 1);
    try { return JSON.parse(inner); } catch { /* continue */ }
    content = inner;
  }
  let fixed = content.replace(/,(\s*[}\]])/g, '$1').replace(/'/g, '"').replace(/\btrue\b/gi, 'true').replace(/\bfalse\b/gi, 'false').replace(/\bnull\b/gi, 'null');
  try { return JSON.parse(fixed); } catch { /* continue */ }
  fixed = fixed.replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:/g, '$1"$2":');
  try { return JSON.parse(fixed); } catch { /* continue */ }
  fixed = fixed.replace(/:\s*([a-zA-Z][a-zA-Z0-9_ \/-]+?)\s*([,\}\]])/g, (m, val, sep) => {
    const t = val.trim();
    if (t === "true" || t === "false" || t === "null") return `:${t}${sep}`;
    if (/^\d+(\.\d+)?$/.test(t)) return `:${t}${sep}`;
    if (t.startsWith('"') && t.endsWith('"')) return `:${t}${sep}`;
    return `:"${t}"${sep}`;
  });
  try { return JSON.parse(fixed); } catch { return null; }
}

function extractRawText(text) {
  if (!text) return "";
  const lines = text.split("\n");
  const respLines = [];
  let inResponse = false, seenAssistant = false;
  for (const line of lines) {
    const s = line.trim();
    if (s.startsWith("====")) { if (seenAssistant) break; continue; }
    if (s.startsWith("Files:") || s.startsWith("Prompt:")) continue;
    if (s.startsWith("Generation:") || s.startsWith("Peak memory:")) continue;
    if (s.includes("<|im_start|>assistant")) { seenAssistant = true; inResponse = true; continue; }
    if (inResponse) respLines.push(line);
  }
  let result = respLines.join("\n").trim();
  result = result.replace(/\n={3,}[\s\S]*$/, "").trim();
  result = result.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  return result || (!seenAssistant ? text.trim() : "");
}

function stripThinkBlocks(text) {
  return text ? text.replace(/^<think>[\s\S]*?<\/think>\s*/g, "") : text;
}

function normalizePerception(perception) {
  return { ...perception };
}

// ── Geocoding ─────────────────────────────────────────────────────────────

async function enrichLocation(location) {
  if (!location || location.lat == null || location.lng == null) return location;
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${location.lat}&lon=${location.lng}&format=json&zoom=14`, {
      headers: { "User-Agent": "markcut-vision/1.0" },
    });
    if (!res.ok) return location;
    const data = await res.json();
    return { ...location, place: data?.display_name || data?.name || null };
  } catch { return location; }
}

// ═════════════════════════════════════════════════════════════════════════
// Metadata extraction (default mode)
// ═════════════════════════════════════════════════════════════════════════

async function runMetadataMode(folder, pickSet, dryRun, progress) {
  emitInfo(`\n🔍 Scanning for metadata: ${folder}`);
  const { images, videos } = scanMedia(folder);
  emitInfo(`  Found ${images.length} images, ${videos.length} videos`);

  if (images.length === 0 && videos.length === 0) {
    emitWarn("No media files found.");
    return;
  }

  const { results } = loadMetadata(folder);
  if (!dryRun) progress("metadata", "Extracting source metadata");

  for (const filePath of [...images, ...videos]) {
    if (pickSet.size > 0 && !pickSet.has(basename(filePath))) continue;
    const base = basename(filePath);
    const isVideo = VIDEO_EXTS.has(extname(filePath).toLowerCase());
    emitInfo(`\n${isVideo ? "🎬" : "📷"} ${base}`);

    if (dryRun) { if (!results[base]) results[base] = { _dryRun: true }; continue; }

    const meta = extractMetadata(filePath);
    const existing = results[base] || {};
    results[base] = {
      ...existing,
      width: meta.width || existing.width || 0,
      height: meta.height || existing.height || 0,
      created: meta.created || existing.created || null,
      location: meta.location || existing.location || null,
      ...(isVideo ? { duration: meta.duration || existing.duration || null } : {}),
    };
    writeFileSync(join(folder, "metadata.json"), JSON.stringify(results, null, 2), "utf-8");
    emitInfo(`  ${meta.width}x${meta.height}${meta.created ? `, ${meta.created}` : ""}${meta.duration ? `, ${meta.duration.toFixed(1)}s` : ""}`);
  }

  emitInfo(`\n📊 Metadata extracted: ${Object.keys(results).length} files → metadata.json`);
}

// ═════════════════════════════════════════════════════════════════════════
// Label preview + full pipeline (--label mode)
// ═════════════════════════════════════════════════════════════════════════

function buildPreviewTree(folder, metadata) {
  // Build a map of lowercase basename → actual filename for case-sensitive matching
  const allFiles = readdirSync(folder);
  const fileMap = new Map();
  for (const f of allFiles) {
    const st = statSync(join(folder, f));
    if (!st.isFile()) continue;
    const key = f.toLowerCase();
    if (!fileMap.has(key)) fileMap.set(key, f);
  }

  const entries = [];
  for (const [baseName, data] of Object.entries(metadata)) {
    const actualName = fileMap.get(baseName.toLowerCase());
    if (!actualName) continue;
    const filePath = join(folder, actualName);
    const isVideo = VIDEO_EXTS.has(extname(actualName).toLowerCase());
    const existingHints = data.userHints ? { ...data.userHints } : (data.userHint ? { overall: data.userHint } : null);
    entries.push({
      name: baseName,
      created: data.created || "1970-01-01T00:00:00Z",
      relSrc: `${actualName}`,
      dur: isVideo ? (data.duration || 5) : 3,
      isVideo,
      userHints: existingHints,
    });
  }
  entries.sort((a, b) => a.created.localeCompare(b.created));

  // Random seed for TTI/TTV generation.
  const seed = Math.floor(Math.random() * 0xFFFFFFFF);

  return {
    id: "root", type: "root", width: 1080, height: 1920, fps: 30,
    seed, isSeries: true, transition: "fade", transitionTime: 0.5,
    children: entries.map((e) => ({
      id: e.name, type: "folder", isSeries: false,
      children: [{
        id: `${e.name}-media`,
        type: e.isVideo ? "video" : "image",
        src: e.relSrc, fit: "cover",
        start: 0, end: e.dur,
        // Preserve existing labels from metadata so re-labeling shows them
        userHints: e.userHints || undefined,
      }],
    })),
  };
}

function mergeLabelsIntoMetadata(folder, metadata) {
  const labelsPath = join(folder, "labels.json");
  if (!existsSync(labelsPath)) {
    emitWarn("No labels.json found — no hints to merge.");
    return metadata;
  }
  const labelsTree = JSON.parse(readFileSync(labelsPath, "utf-8"));
  const children = labelsTree.children || [];
  let mergeCount = 0;
  for (const child of children) {
    const media = child.children?.[0];
    if (!media) continue;
    const baseName = child.id;
    if (!metadata[baseName]) continue;
    // New format: media.userHints = { overall: "...", timed: { at_XXXX: "...", ... } }
    if (media.userHints) {
      const hints = media.userHints;
      const merged = {};
      if (hints.overall) merged.overall = hints.overall;
      if (hints.timed && typeof hints.timed === "object") {
        const timedMerged = {};
        for (const [key, val] of Object.entries(hints.timed)) {
          if (val) timedMerged[key] = val;
        }
        if (Object.keys(timedMerged).length > 0) merged.timed = timedMerged;
      }
      if (Object.keys(merged).length > 0) {
        metadata[baseName].userHints = merged;
        // For backward compat, also set userHint to the overall or first timed
        metadata[baseName].userHint = hints.overall || (hints.timed ? Object.values(hints.timed)[0] : "") || "";
        mergeCount++;
      }
    } else if (media.description) {
      // Legacy format: single description
      metadata[baseName].userHint = media.description;
      metadata[baseName].userHints = { overall: media.description };
      mergeCount++;
    }
  }
  try { rmSync(labelsPath, { force: true }); } catch {}
  emitInfo(`  Merged ${mergeCount} labels → userHints in metadata.json`);
  return metadata;
}

// ── Perception helpers ────────────────────────────────────────────────────

async function analyzeImage(imagePath, normPath, prompts, context = "", userHint = "", userHints = null, quality = inputQuality()) {
  let ctxParts = [];
  if (context) ctxParts.push(`Context: ${context}`);
  if (userHint) ctxParts.push(`User hint: ${userHint}`);
  const ctx = ctxParts.length > 0 ? ctxParts.join("\n") + "\n\n" : "";
  const prompt = getPrompt(prompts, "image-perception") + (ctx ? "\n\nSource context (claims to verify):\n"+ctx.trim() : "");
  const raw = await runITT(normPath, prompt, DEFAULT_ITT_CLI, quality);
  const parsed = looseJSONParse(raw);
  const rawText = stripThinkBlocks(extractRawText(raw));
  return normalizePerception({
    desc: (typeof parsed?.desc === "string" ? parsed.desc : rawText).trim(),
  });
}

/**
 * Build a merged cue timeline from VTT cues, user hints, and ffprobe scene changes.
 * Start with VTT cues as the base, then merge in user hint timestamps (highest
 * priority) and ffprobe scene changes (lowest). Sorts by time and deduplicates
 * boundaries within 500ms keeping the highest-weight source.
 *
 * Returns a unified array of { timeMs, sourceTag, label } ready for the prompt.
 */
function buildMergedCues(userHint, cues, sceneChangesMs, totalDurationMs) {
  const entries = [];

  // Source weight: userHint=3, VTT/subtitle=2, ffprobe scene=1
  // Track earliest occurrence per timestamp cluster for weight comparison

  // 1. VTT cues as the base
  for (const cue of cues) {
    const t = Math.floor(cue.end * 1000);
    if (t > 0 && t < totalDurationMs) {
      entries.push({ timeMs: t, source: 2, sourceTag: "subtitle", label: cue.text.slice(0, 80) });
    }
  }

  // 2. Merge user hints into the timeline (highest weight)
  // Supports both flat { at_XXXX: "..." } and nested { overall: "...", timed: { at_XXXX: "..." } }
  var hintSrc = userHint;
  if (hintSrc && typeof hintSrc === "object" && !Array.isArray(hintSrc)) {
    // If userHint has a "timed" sub-object, prefer entries from there
    var timedEntries = hintSrc.timed && typeof hintSrc.timed === "object" ? hintSrc.timed : hintSrc;
    for (const [key, val] of Object.entries(timedEntries)) {
      const m = key.match(/^at[_-]?(\d+)$/);
      if (m) {
        const t = parseInt(m[1], 10);
        if (t > 0 && t < totalDurationMs) {
          entries.push({ timeMs: t, source: 3, sourceTag: "userHint", label: String(val) });
        }
      }
    }
  }

  // 3. Merge ffprobe scene changes (lowest weight)
  for (const t of sceneChangesMs) {
    if (t > 0 && t < totalDurationMs) {
      entries.push({ timeMs: t, source: 1, sourceTag: "scene", label: "(shot change)" });
    }
  }

  // Sort by time, then by weight descending (so higher weight wins dedup)
  entries.sort((a, b) => a.timeMs - b.timeMs || b.source - a.source);

  // Deduplicate: within 500ms, keep the first (highest-weight, since sorted above)
  const merged = [];
  for (const e of entries) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.timeMs - e.timeMs) < 500) continue;
    merged.push(e);
  }

  return merged;
}

/** Make a source-time-faithful, metadata-stripped clip for one VTT segment.
 * Never seek a long video's uniformly sampled understanding copy with original
 * timestamps, and never let an empty ffmpeg output masquerade as evidence.
 */
function extractOriginalSegment(original, output, startSec, durationSec, quality = inputQuality()) {
  if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error("Invalid source segment range");
  }
  const clipFilter = scaleFilter(quality.video)+",pad='ceil(iw/2)*2':'ceil(ih/2)*2':-1:-1";
  try { rmSync(output, { force: true }); } catch {}
  run(`ffmpeg -y -i ${shQuote(original)} -ss ${startSec} -t ${durationSec} -map_metadata -1 -map_chapters -1 -vf ${shQuote(clipFilter)} -map 0:v:0 -map 0:a:0? -c:v libx264 -preset fast -crf ${videoCrf(quality)} -c:a aac -b:a 64k -fflags +genpts ${shQuote(output)}`, { timeout: 120_000 });
  const actualDuration = getVideoDuration(output);
  if (!Number.isFinite(actualDuration) || actualDuration <= 0) {
    try { rmSync(output, { force: true }); } catch {}
    throw new Error(`Cannot decode source segment at ${startSec}s for ${durationSec}s`);
  }
  return output;
}

async function analyzeVideo(videoPath, normInfo, normDir, prompts, context = "", userHint = "", sampleInterval = DEFAULT_VTT_SAMPLE_INTERVAL, userHints = null, skipSTT = false, onTiming = () => {}, quality = inputQuality()) {
  let ctxParts = [];
  if (context) ctxParts.push(`Context: ${context}`);
  if (userHint && typeof userHint === "string") ctxParts.push(`User hint: ${userHint}`);
  const ctx = ctxParts.length > 0 ? ctxParts.join("\n") + "\n\n" : "";
  const perception = {};

  const timings = {};
  // Independent speech and visual evidence can overlap; the provider queues
  // retain their global limits. Wait for both even when one fails.
  const speech = timed(timings, "asr", () => skipSTT
    ? {subtitle:null,speechStatus:"skipped"} : runSTT(videoPath, normDir, DEFAULT_STT_CLI));
  const videoPrompt = getPrompt(prompts,"video-perception") + (ctx ? "\n\nSource context (claims to verify):\n"+ctx.trim() : "");
  const visual = timed(timings, "wholeVtt", () => cachedVideoObservation(normInfo.path, normDir, videoPrompt, sampleInterval,quality));
  const settled = await Promise.allSettled([speech,visual]);
  for (const result of settled) if (result.status === "rejected") throw result.reason;
  Object.assign(perception, settled[0].value);
  const descRaw = settled[1].value;
  if (!descRaw.trim()) throw new Error("Video-to-text returned no verified visual response");
  perception.desc = stripThinkBlocks(extractRawText(descRaw)).trim();

  // 3. Build merged cue timeline from VTT + user hints + ffprobe
  const cues = perception.subtitle ? parseVTT(join(dirname(videoPath), perception.subtitle)) : [];
  const totalDurMs = Math.round((normInfo.trimmedDuration || getVideoDuration(videoPath)) * 1000);

  // Parse userHint/userHints: string → overall context only; object with at_* keys → timestamp boundaries
  let hintObject = {};
  if (userHints && typeof userHints === "object") {
    // New format: { overall: "...", at_XXXX: "...", ... }
    hintObject = userHints;
  } else if (userHint && typeof userHint === "object") {
    hintObject = userHint;
  }

  const sceneChangesMs = detectSceneChanges(normInfo.path);
  if (sceneChangesMs.length > 0) emitInfo(`  ffprobe: ${sceneChangesMs.length} scene changes detected`);

  const mergedCues = buildMergedCues(hintObject, cues, sceneChangesMs, totalDurMs);
  emitInfo(`  ${mergedCues.length} unified boundary cues`);

  // 4. Feed the merged timeline to the LLM for final segment merging
  let segments = {};
  if (mergedCues.length > 0 || (DEFAULT_VTT_CLI && perception.desc)) {
    const candidateLines = mergedCues.map(c => `- ${c.timeMs}ms [${c.sourceTag}]: ${c.label}`).join("\n");
    const transcript = cues.map(c => `${formatTime(c.start)} --> ${formatTime(c.end)}\n${c.text}`).join("\n\n");

    const segInput = `Candidates:\n${candidateLines}\n\nTranscript:\n${transcript || "(no transcript available)"}\n\nObserved whole-video evidence (approximate timing; corroborate with cues):\n${perception.desc}\n\nDuration: ${totalDurMs}ms`;
    const segPrompt = getPrompt(prompts, "detect-scenes") + (ctx ? "\n\nSource context (claims to verify):\n"+ctx.trim() : "") + "\nFor each segment, if the whole-video description contains visual observations specific to that interval, copy one exact contiguous passage from that description into vision (include its timing/context where available) and set visionStatus to observed. Do not paraphrase or concatenate passages. If no suitable passage exists, omit vision or mark visionStatus unverified. Never infer visuals from ASR or hints; do not copy orientation markers.";
    // Use agent CLI with a dummy input (detect-scenes is text reasoning; agent CLI handles text + vision)
    const tmpDir = join(__dirname, ".tmp");
    mkdirSync(tmpDir, { recursive: true });
    const dummyInput = join(tmpDir, "_.png");
    if (!existsSync(dummyInput)) {
      writeFileSync(dummyInput, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    }
    const segRaw = await timed(timings, "segmentation", () => runAgent(dummyInput, `${segPrompt}\n\nInput:\n${segInput}`, DEFAULT_AGENT_CLI || DEFAULT_ITT_CLI, basename(videoPath)));
    const segParsed = looseJSONParse(segRaw);

    if (!segRaw.trim() || !segParsed || typeof segParsed !== "object" || Array.isArray(segParsed)) {
      throw new Error("Semantic segmentation Agent returned no valid structured response for " + basename(videoPath));
    }
    if (Object.keys(segParsed).length > 0) {
      const ranges = Object.keys(segParsed).map(key => {
        const match = /^(\d+)to(\d+)$/.exec(key);
        if (!match || !segParsed[key] || typeof segParsed[key] !== "object" || Array.isArray(segParsed[key])) {
          throw new Error("Invalid Agent segment entry " + key);
        }
        return { start: Number(match[1]), end: Number(match[2]) };
      }).sort((x,y) => x.start-y.start);
      // Validate the optional project-supplied spoken instruction annotations.
      // These remain metadata only: no action or edit is applied by Markcut.
      for (const [key, segment] of Object.entries(segParsed)) {
        if (segment.instructions == null) continue;
        if (!Array.isArray(segment.instructions)) throw new Error("Invalid Agent instructions on " + key);
        const [start,end] = key.split("to").map(Number);
        for (const instruction of segment.instructions) {
          if (!instruction || typeof instruction.utterance !== "string" || !instruction.utterance.trim() ||
              typeof instruction.intent !== "string" || !instruction.intent.trim() ||
              typeof instruction.time_seconds !== "number" || !Number.isFinite(instruction.time_seconds) ||
              instruction.time_seconds * 1000 < start || instruction.time_seconds * 1000 > end) {
            throw new Error("Unverifiable Agent instruction on " + key);
          }
        }
      }
      // Semantic segments index meaningful source intervals, not a partition.
      for (const range of ranges) {
        if (range.start < 0 || range.end <= range.start || range.end > totalDurMs) {
          throw new Error("Agent segment range must be within the original source");
        }
      }
      segments = segParsed;
      emitInfo("  Agent merged into " + Object.keys(segments).length + " source segments");
    } else {
      emitInfo("  Agent found no justified semantic boundaries; preserving one full-source segment");
    }
  }

  // Fallback: no boundaries at all → single full-video segment
  if (Object.keys(segments).length === 0) {
    emitInfo(`  No segment boundaries — using full video as single segment`);
    segments = { [`0to${totalDurMs}`]: { description:"Full source", subtitle:"", vision:perception.desc.replace(/^\s*ORIENTATION_CW=[^\n]*\n?/i,"").trim(), visionStatus:"observed" } };
  }

  // 5. Reuse observed whole-video evidence; direct segment VTT only for missing evidence or potential source rotation.
  perception.segments = {};
  if (Object.keys(segments).length > 0) {
    const segDir = mkdtempSync(join(normDir, "segments-"));
    let reused = 0, direct = 0;
    const segmentStart = performance.now();
    const needsRotationEvidence = /^\s*ORIENTATION_CW=(90|180|270);\s*CONFIDENCE=high/i.test(perception.desc);
    try {
      const visSegPrompt = videoPrompt;

      for (const [key, seg] of Object.entries(segments)) {
        const msMatch = key.match(/^(\d+)to(\d+)$/);
        if (!msMatch) continue;
        const startMs = parseInt(msMatch[1], 10);
        const endMs = parseInt(msMatch[2], 10);
        if (endMs <= startMs) continue;

        const startSec = startMs / 1000;
        const durSec = (endMs - startMs) / 1000;

        const segmentCues = cues.filter(c=>c.end > startSec && c.start < endMs/1000);
        seg.subtitle = segmentCues.map(c=>c.text).join(" ");
        if (!needsRotationEvidence && seg.visionStatus === "observed" &&
            typeof seg.vision === "string" && seg.vision.trim() &&
            !/ORIENTATION_CW=/i.test(seg.vision) &&
            perception.desc.replace(/\s+/g," ").includes(seg.vision.trim().replace(/\s+/g," "))) {
          seg.vision = seg.vision.trim();
          seg.visionEvidence = "whole-video";
          seg.visionTimeBasis = "whole-video-evidence";
          reused++;
          continue;
        }
        const clipName = `${basename(normInfo.path, extname(normInfo.path))}_seg_${key}.mp4`;
        const clipOut = join(segDir, clipName);
        const clipPath = extractOriginalSegment(videoPath, clipOut, startSec, durSec, quality);
        const segmentPrompt = visSegPrompt + `\n\nOriginal source interval: ${startSec}s–${endMs/1000}s. Clip time zero corresponds to ${startSec}s in the original. Report approximate times relative to this clip; distinguish from original ASR timing.\nSubtitle cues (ASR or supplied evidence, not ground truth):\n${segmentCues.map(c=>`${formatTime(c.start)} --> ${formatTime(c.end)}\n${c.text}`).join("\n") || "(none available)"}`;
        const segRawVis = await cachedVideoObservation(clipPath, normDir, segmentPrompt, sampleInterval,quality);
        const segVisText = extractRawText(segRawVis);
        seg.vision = stripThinkBlocks(segVisText).trim();
        if (!seg.vision?.trim()) throw new Error(`Segment ${key} returned no verified visual response`);
        seg.visionEvidence = "direct-segment";
        seg.visionTimeBasis = "segment-relative";
        seg.visionStatus = "observed";
        direct++;
        try { rmSync(clipPath, { force: true }); } catch {}
      }
    } finally { rmSync(segDir, { recursive: true, force: true }); }
    timings.segmentVtt = Math.round((performance.now()-segmentStart)/1000*100)/100;
    const summary = {...timings,reusedSegments:reused,directSegments:direct};
    emitInfo(`Vision timing ${basename(videoPath)} (wall seconds, includes queue wait): ${JSON.stringify(summary)}`);
    onTiming(summary);
    perception.segments = segments;
  }

  return normalizePerception(perception);
}

// ── Full pipeline runner (step 2: label → normalize → percept → segments) ──

async function runFullPipeline(folder, prompts, context, pickSet, vttSampleInterval, skipSTT, dryRun, progress, quality) {
  const metadataPath = join(folder, "metadata.json");

  // ── Ensure metadata exists ──────────────────────────────────────────
  if (!existsSync(metadataPath)) {
    emitInfo(`\n📋 No metadata.json found. Extracting metadata first...`);
    await runMetadataMode(folder, pickSet, false, progress);
  }

  if (!existsSync(metadataPath)) {
    emitError("No media files found — nothing to process.");
    return;
  }

  const { results: metadata } = loadMetadata(folder);
  if (Object.keys(metadata).length === 0) {
    emitError("metadata.json is empty — no media found.");
    return;
  }

  // ── Build preview and open label server ─────────────────────────────
  emitInfo(`\n🏗️  Building preview from metadata (${Object.keys(metadata).length} entries)...`);
  const previewTree = buildPreviewTree(folder, metadata);
  const previewJsonPath = join(folder, ".preview.json");
  writeFileSync(previewJsonPath, JSON.stringify(previewTree, null, 2), "utf-8");

  const playerServer = join(__dirname, "..", "player", "server.mjs");
  if (!existsSync(playerServer)) {
    emitError(`Player server not found at ${playerServer}`);
    process.exit(1);
  }

  emitInfo(`\n🏷️  Opening label preview...`);
  emitInfo(`  Label each scene, then close the browser/tab when done.`);
  emitInfo(`  Labels will be merged into metadata.json as user hints.\n`);

  const port = 3031;
  const child = spawn("node", [playerServer, previewJsonPath, "--label", `--port=${port}`], {
    cwd: resolve(__dirname, "..", ".."),
    stdio: ["ignore", "pipe", "inherit"],
  });

  let serverReady = false;
  if (child.stdout) {
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      if (!serverReady && chunk.toString().includes("Player ready")) {
        serverReady = true;
        try { execSync(`open http://localhost:${port}`, { stdio: "ignore" }); } catch {}
      }
    });
  }

  // Wait for user to close the browser tab / label server
  await new Promise((resolvePromise) => { child.on("exit", () => resolvePromise()); });

  // ── Merge labels into metadata ──────────────────────────────────────
  emitInfo(`\n💾 Merging labels into metadata.json...`);
  const updatedMetadata = mergeLabelsIntoMetadata(folder, metadata);
  writeFileSync(metadataPath, JSON.stringify(updatedMetadata, null, 2), "utf-8");
  emitSuccess(`metadata.json updated with user hints`);

  try { rmSync(previewJsonPath, { force: true }); } catch {}

  // ── Proceed with the rest of the pipeline ──────────────────────────
  if (dryRun) {
    emitInfo("\n⚠️  Dry run — skipping normalize + percept after label merge.");
    return;
  }

  await runNormalizeAndPercept(folder, metadataPath, prompts, context, pickSet, vttSampleInterval, skipSTT, progress, quality);
}

// ── Normalize + Percept (internal step) ───────────────────────────────────

async function runNormalizeAndPercept(folder, metadataPath, prompts, context, pickSet, vttSampleInterval, skipSTT, progress, quality) {
  const { results, cacheMap } = loadMetadata(folder);
  // Recover an interrupted atomic orientation replacement before reading pixels.
  const pending = Object.keys(results).filter(name => results[name].orientation?.status === "pending" &&
    (pickSet.size === 0 || pickSet.has(name)));
  if (pending.length) await correctOrientations(folder, pending, results);
  const cache = { ...cacheMap };
  const normDir = join(folder, ".normalized");
  mkdirSync(normDir, { recursive: true });

  const allFiles = readdirSync(folder);
  const imageFiles = allFiles.filter(f => IMAGE_EXTS.has(extname(f).toLowerCase()));
  const videoFiles = allFiles.filter(f => VIDEO_EXTS.has(extname(f).toLowerCase()));

  emitInfo(`\n🔧 Normalizing + perceiving: ${folder}`);
  emitInfo(`  ${imageFiles.length} images, ${videoFiles.length} videos`);

  // Orientation is part of full Vision, not an option or a downstream gate.
  // Keep original source time ranges; refresh only proxies after a correction.
  async function finishOrientation(base, original, type, duration, command, cached) {
    const item = results[base];
    if (!cached || !["upright", "corrected", "uncertain"].includes(item.orientation?.status)) {
      await correctOrientations(folder, [base], results);
    }
    if (item.orientation?.status === "corrected") {
      const proxy = type === "image" ? normalizeImage(original, normDir,quality)
        : normalizeVideo(original, normDir, duration,quality).path;
      item.normalized = proxy !== original ? ".normalized/" + basename(proxy) : null;
      item._normalizedQuality=proxy!==original?qualityReceipt(quality,type):null;
      item._cache = perceptionCacheKey(original, command, type);
      delete item.perception.spatial;
    }
    // The machine marker is input evidence, not a downstream edit instruction.
    const clean = text => typeof text === "string" ? text.replace(/^\s*ORIENTATION_CW=(?:0|90|180|270|uncertain);\s*CONFIDENCE=(?:high|low)[^\S\n]*\n?/i, "").trim() : text;
    item.perception.desc = clean(item.perception.desc);
    for (const seg of Object.values(item.perception.segments || {})) seg.vision = clean(seg.vision);
    writeFileSync(metadataPath, JSON.stringify(results, null, 2), "utf-8");
  }

  function preserveSpatial(meta,perception,source) {
    const spatial=meta.perception?.spatial;
    if(spatial?.sourceFingerprint?.startsWith("sha256:")&&spatial.sourceFingerprint===spatialSourceFingerprint(source))perception.spatial=spatial;
    else delete perception.spatial;
  }

  const selected = [...imageFiles, ...videoFiles].filter(f => !pickSet.size || pickSet.has(f));
  let completed = 0;
  progress("vision", `Discovered ${selected.length} media files`, selected.length ? {completed,total:selected.length} : {});
  // Process images
  for (const fileName of imageFiles) {
    if (pickSet.size > 0 && !pickSet.has(fileName)) continue;
    const base = fileName;
    const meta = results[base];
    if (!meta) { emitWarn(`  No metadata for ${fileName}, skipping.`); continue; }
    const userHint = meta.userHints?.overall || meta.userHint || "";
    const userHints = meta.userHints || (userHint ? { overall: userHint } : {});

    emitInfo(`\n📷 Image: ${base}${userHint ? ` (hint: "${userHint}")` : ""}`);
    const imgPath = join(folder, fileName);
    progress("vision", `Processing ${base} (${completed+1}/${selected.length})`, {completed,total:selected.length});
    const normPath = normalizeImage(imgPath, normDir,quality);
    if(normPath===imgPath)throw Error("Image normalization failed; refusing raw upload: "+base);

    let perception = {};
    let cacheKey = "";
    const imgPrompt = getPrompt(prompts,"image-perception") + ((context || userHint) ? "\n\nSource context (claims to verify):\n"+[context?`Context: ${context}`:"",userHint?`User hint: ${userHint}`:""].filter(Boolean).join("\n") : "");
    const imgInput = shQuote("__normalized_image__");
    const imgCmd = substituteTemplate(DEFAULT_ITT_CLI, {
      input: imgInput, prompt: imgPrompt, prompt_quoted: shQuote(imgPrompt), input_quality:quality.name,
    });
    cacheKey = perceptionCacheKey(imgPath, imgCmd + "\0av-perception-v4\0" + String(visionProfile) + qualityCacheKey(quality), "image");
    if (cache[cacheKey]) {
      perception = cache[cacheKey];
      emitInfo(`  (cached)`);
    } else {
      perception = await analyzeImage(imgPath, normPath, prompts, context, userHint, userHints,quality);
      if (perception.desc && perception.speechStatus !== "failed") cache[cacheKey] = perception;
      emitInfo(`  ${perception.desc?.slice(0, 80)}...`);
    }
    preserveSpatial(meta,perception,imgPath);
    results[base] = { ...meta, normalized: normPath !== imgPath ? ".normalized/" + basename(normPath) : null, perception, _cache: cacheKey, _visionProfile: visionProfile, _visionInputQuality:qualityReceipt(quality,"image"), _normalizedQuality:qualityReceipt(quality,"image") };
    await finishOrientation(base, imgPath, "image", null, imgCmd + "\0av-perception-v4\0" + String(visionProfile) + qualityCacheKey(quality), !!cacheMap[cacheKey]);

    // Enrich location for images too
    let location = meta.location;
    if (location) location = await enrichLocation(location);
    if (location !== meta.location) {
      results[base] = { ...results[base], location };
      writeFileSync(metadataPath, JSON.stringify(results, null, 2), "utf-8");
    }
    completed++;
  }

  // Process videos in bounded batches; only the coordinator writes metadata/orientation.
  const videoNames = videoFiles.filter(name => !pickSet.size || pickSet.has(name));
  async function prepareVideo(fileName, ordinal) {
    const base = fileName;
    const meta = results[base];
    if (!meta) { emitWarn(`  No metadata for ${fileName}, skipping.`); return null; }
    const userHint = meta.userHints?.overall || meta.userHint || "";
    const userHints = meta.userHints || (userHint ? { overall: userHint } : {});

    emitInfo(`\n🎬 Video: ${base}${userHint ? ` (hint: "${userHint}")` : ""}`);
    const vidPath = join(folder, fileName);
    // Existing metadata.json may contain an incomplete or incorrectly parsed
    // ExifTool Duration from a previous extraction. Reconcile against the
    // original container before using it for segmentation and handoff.
    const originalDuration = getVideoDuration(vidPath);
    if (!Number.isFinite(originalDuration) || originalDuration <= 0)
      throw new Error(`Video has no usable original duration: ${fileName}`);
    meta.duration = originalDuration;
    progress("vision", `Processing ${base} (${ordinal}/${selected.length})`, {completed,total:selected.length});
    const fileStart = performance.now();
    const normInfo = normalizeVideo(vidPath, normDir, originalDuration,quality);
    if(normInfo.path===vidPath)throw Error("Video normalization failed; refusing raw upload: "+base);
    let perception = {};
    let cacheKey = "";
    const vidPrompt = getPrompt(prompts,"video-perception") + ((context || userHint) ? "\n\nSource context (claims to verify):\n"+[context?`Context: ${context}`:"",userHint?`User hint: ${userHint}`:""].filter(Boolean).join("\n") : "");
    let vttActualCmd;
    if (DEFAULT_VTT_CLI) {
      vttActualCmd = substituteTemplate(DEFAULT_VTT_CLI, {
        input: shQuote("__normalized_video__"), prompt: vidPrompt, prompt_quoted: shQuote(vidPrompt),
        sample_interval: String(vttSampleInterval), input_quality:quality.name, input_max_dimension:String(quality.video??"original"),
      });
    } else {
      const dur = meta.duration || 0;
      const n = Math.max(5, Math.min(10, Math.ceil(dur / vttSampleInterval)));
      const framePaths = Array.from({ length: n }, (_, i) => `__normalized_frame__${String(i + 1).padStart(3, "0")}.jpg`);
      vttActualCmd = substituteTemplate(DEFAULT_ITT_CLI, { input: framePaths.map(p => `@${p}`).join(" "), prompt: vidPrompt, prompt_quoted: shQuote(vidPrompt), input_quality:quality.name });
    }
    const cacheCommand = vttActualCmd + "\0av-perception-v4\0" + qualityCacheKey(quality) + "\0" + String(visionProfile) + "\0" + getPrompt(prompts, "detect-scenes") + "\0" + JSON.stringify(userHints ?? null) + `\0${PROFILE_CACHE_KEY}\0${vttSampleInterval}\0${skipSTT}\0${DEFAULT_AGENT_CLI}\0${DEFAULT_STT_CLI}`;
    cacheKey = perceptionCacheKey(vidPath, cacheCommand, "video");
    const verifiedCache = cache[cacheKey];
    const cached = !!verifiedCache?.desc && verifiedCache.speechStatus !== "failed" &&
      !!Object.keys(verifiedCache.segments ?? {}).length &&
      Object.values(verifiedCache.segments).every(segment => typeof segment?.vision === "string" && !!segment.vision.trim());
    let timing = null;
    if (cached) {
      perception = verifiedCache;
      emitInfo(`  (cached)`);
    } else {
      perception = await analyzeVideo(vidPath, normInfo, normDir, prompts, context, userHint, vttSampleInterval, userHints, skipSTT, value => {timing=value;},quality);
      if (perception.desc && perception.speechStatus !== "failed") cache[cacheKey] = perception;
    }

    preserveSpatial(meta,perception,vidPath);
    return {base, vidPath, originalDuration, cacheCommand, cached, timing, fileStart, item:{...meta, normalized: normInfo.path !== vidPath ? ".normalized/" + basename(normInfo.path) : null, perception, _cache: cacheKey, _visionProfile: visionProfile,_visionInputQuality:qualityReceipt(quality,"video"),_normalizedQuality:qualityReceipt(quality,"video")}};
  }
  for (let i=0; i<videoNames.length;) {
    const names = [videoNames[i++]];
    if (i<videoNames.length && basename(names[0],extname(names[0])) !== basename(videoNames[i],extname(videoNames[i]))) names.push(videoNames[i++]);
    const settled = await Promise.allSettled(names.map((name,index)=>prepareVideo(name,completed+index+1)));
    for (const result of settled) {
      if (result.status !== "fulfilled" || !result.value) continue;
      const {base,vidPath,originalDuration,cacheCommand,cached,timing,fileStart,item}=result.value;
      if(item.location) item.location=await enrichLocation(item.location);
      results[base]=item;
      await finishOrientation(base,vidPath,"video",originalDuration,cacheCommand,cached);
      completed++;
      const wall = Math.round((performance.now()-fileStart)/1000);
      const detail=timing ? `VTT ${timing.wholeVtt}s, ASR ${timing.asr}s, segment ${timing.segmentation??0}s, fallback VTT ${timing.segmentVtt}s; ${timing.reusedSegments} reused/${timing.directSegments} direct` : "cached evidence";
      progress("vision", `Completed ${base}: ${wall}s (${detail})`, {completed,total:selected.length});
    }
    const failed=settled.find(result=>result.status==="rejected");
    if(failed) throw failed.reason;
  }

  progress("vision", `Vision completed (${completed}/${selected.length} media files processed)`, {completed,total:selected.length});
  emitInfo(`\n✅ Pipeline complete: ${Object.keys(results).length} files → metadata.json`);
}

// ═════════════════════════════════════════════════════════════════════════
// CLI entry
// ═════════════════════════════════════════════════════════════════════════

function printUsage() {
  console.log(`
markcut vision — Analyze images and videos in a folder for video generation

Usage:
  markcut vision <folder>                Full pipeline: extract → normalize → percept → segments → correct confirmed source orientation in place
  markcut vision <folder> --label        Same as default, plus interactive labeling step before AI
  markcut vision <folder> --normalize-only  Produce token-efficient Vision Understanding inputs without AI

Options:
  --label              Open interactive labeling preview before running AI pipeline
  --normalize-only     Full-timeline quality-selected proxies; writes metadata.json; no AI
  --input-quality low|medium|high|original  Input resolution preset (default: low)
  --itt-instruct "text"     Image observation guidance (max 500 characters)
  --vtt-instruct "text"     Video observation guidance (max 500 characters)
  --segment-instruct "text" Semantic segmentation guidance (max 500 characters)
  --instruct "text"         Deprecated alias for --segment-instruct
  --context "text"          Factual source context only (max 500 characters)
  --prompts-file <path> Path to prompts markdown file (default: vision_prompts.md)
  --vtt-sample-interval <n> Sample one video frame every N seconds (default: 5)
  --vtt <template>   Video-to-text CLI, accepts {input}, {prompt_quoted}, {sample_interval}
  --itt <template>   Image-to-text CLI, accepts {input} and {prompt_quoted}
  --agent <template> Semantic segmentation Agent CLI
  --pick <files>       Comma-separated filenames to process
  --skip-stt           Skip speech-to-text for videos
  --dry-run            Show what would be processed without running AI
  --show-prompts       Print the prompts file and exit
  --help               Show this help

Prompt overrides:
  --<prompt-name> "text"  Override any prompt template from vision_prompts.md
`);
}

export async function main(rawArgs) {
  const progress = progressReporter(logMode(rawArgs.slice(2)));
  const selection = extractProfileArgument(rawArgs.slice(2));
  const args = [...rawArgs.slice(0,2), ...selection.argv];
  let folder = "";
  let promptsFile = PROMPTS_FILE;
  let showPrompts = false;
  let context = "";
  const customInstructions = new Map();
  let vttSampleInterval = DEFAULT_VTT_SAMPLE_INTERVAL;
  let skipSTT = false;
  let dryRun = false;
  let doLabel = false;
  let normalizeOnly = false;
  let qualityName;
  let candidateMode = false;
  let output = "";
  let modelCommand = "";
  let transcriptFile = "";
  let candidateId = "";
  let sourceId = "";
  let start = Number.NaN;
  let end = Number.NaN;
  const pickSet = new Set();
  const promptOverrides = new Map();

  let i = 2;
  if (args[i] === "vision") i++;
  if (args[i] && !args[i].startsWith("--")) folder = args[i++];

  while (i < args.length) {
    const flag = args[i++];
    if (flag === "--help") { printUsage(); return; }
    else if (flag === "--log") { logMode([flag,args[i++]]); }
    else if (flag === "--label") { doLabel = true; }
    else if (flag === "--normalize-only") { normalizeOnly = true; }
    else if (flag === "--input-quality" || flag.startsWith("--input-quality=")) { if(qualityName!==undefined)throw Error("Duplicate --input-quality"); qualityName=flag==="--input-quality"?args[i++]:flag.slice("--input-quality=".length); if(!qualityName)throw Error("--input-quality requires low, medium, high or original"); inputQuality(qualityName); }
    else if (flag === "--candidate") { candidateMode = true; }
    else if (flag === "--output" && args[i]) { output = resolve(args[i++]); }
    else if (flag === "--model-command" && args[i]) { modelCommand = args[i++]; }
    else if (flag === "--transcript-file" && args[i]) { transcriptFile = resolve(args[i++]); }
    else if (flag === "--candidate-id" && args[i]) { candidateId = args[i++]; }
    else if (flag === "--source-id" && args[i]) { sourceId = args[i++]; }
    else if (flag === "--start" && args[i]) { start = Number.parseFloat(args[i++]); }
    else if (flag === "--end" && args[i]) { end = Number.parseFloat(args[i++]); }

    else if (flag === "--prompts-file" && args[i]) { promptsFile = resolve(args[i++]); }
    else if (flag === "--vtt-sample-interval" && args[i]) { vttSampleInterval = parseInt(args[i++], 10) || DEFAULT_VTT_SAMPLE_INTERVAL; }
    else if (Object.hasOwn(instructionOptions,flag)) {
      const name=instructionOptions[flag];
      if(customInstructions.has(name))throw Error('Duplicate custom instruction scope: '+name);
      customInstructions.set(name,boundedInstruction(args[i++],flag));
    }
    else if (flag === "--context") { context = boundedInstruction(args[i++],flag); }
    else if (flag === "--show-prompts") { showPrompts = true; }
    else if (flag === "--skip-stt") { skipSTT = true; }
    else if (flag === "--pick" && args[i]) { for (const f of args[i++].split(",")) pickSet.add(f.trim()); }
    else if (flag === "--dry-run") { dryRun = true; }
    else if (flag.startsWith("--") && args[i]) { promptOverrides.set(flag.slice(2), args[i++]); }
  }

  const quality=inputQuality(qualityName);
  const prompts = loadPrompts(PROMPTS_FILE);
  for (const [name, value] of Object.entries(readProfile(selection.profilePath).prompts || {})) prompts.set(name,value);
  if (promptsFile !== PROMPTS_FILE) {
    if (!existsSync(promptsFile)) throw new Error("Prompts file not found: " + promptsFile);
    for (const [name,value] of loadPrompts(promptsFile)) {
      if (!prompts.has(name)) throw new Error("Unknown prompt in file: " + name);
      prompts.set(name,value);
    }
  }
  for (const [name, value] of promptOverrides) {
    if (!prompts.has(name)) throw new Error(`Unknown vision option: --${name}. See markcut vision --help and available prompt names.`);
    prompts.set(name, value);
  }

  // Keep operation-specific guidance separate from factual scene context.
  applyInstructions(prompts,customInstructions);
  if (showPrompts) {
    console.log([...prompts].map(([name,value])=>`## ${name}\n\n~~~md\n${value}\n~~~`).join("\n\n")); return;
  }
  if (!folder) { throw new Error("No folder specified. Run markcut vision --help for usage."); }
  folder = resolve(folder);
  if (!existsSync(folder)) { emitError(`Folder not found: ${folder}`); process.exit(1); }
  if (candidateMode) {
    if(customInstructions.size)throw Error("Scoped full-Vision instructions do not apply to candidate mode");
    if(qualityName!==undefined)throw Error("--input-quality is not supported by candidate mode");
    if (statSync(folder).isFile() && !VIDEO_EXTS.has(extname(folder).toLowerCase()) && extname(folder).toLowerCase() !== ".json") {
      emitError("Candidate mode accepts one video file or a JSON candidate manifest.");
      process.exit(1);
    }
    await runCandidateVision(folder, {
      context,
      output,
      modelCommand,
      transcriptFile,
      candidateId,
      sourceId,
      start,
      end,
      prompts,
    });
    return;
  }

  if (normalizeOnly) {
    if (doLabel || candidateMode || dryRun || pickSet.size > 0) {
      throw new Error('--normalize-only cannot be combined with label, candidate, pick or dry-run');
    }
    const media = scanMedia(folder);
    if (media.images.length + media.videos.length === 0) throw new Error('No Vision Understanding source media');
    // Keep existing perception: normalization only edits proxy and source metadata.
    await runMetadataMode(folder, new Set(), false, progress);
    const { results } = loadMetadata(folder);
    const normDir = join(folder, '.normalized');
    mkdirSync(normDir, { recursive: true });
    const files = [];
    for (const original of [...media.images, ...media.videos]) {
      progress("normalize", `Normalizing ${basename(original)}`, {completed:files.length,total:media.images.length+media.videos.length});
      const filename = basename(original);
      const image = IMAGE_EXTS.has(extname(original).toLowerCase());
      const duration = image ? null : getVideoDuration(original);
      const normalized = image ? normalizeImage(original, normDir,quality)
        : duration > 0 ? normalizeVideo(original, normDir, duration,quality).path : original;
      const usable = normalized !== original && existsSync(normalized);
      results[filename] = { ...results[filename],
        normalized: usable ? '.normalized/' + basename(normalized) : null,
        _normalizedQuality:usable?qualityReceipt(quality,image?"image":"video"):null,
        ...(image ? {} : {duration}) };
      files.push({ source: filename, path: usable ? normalized : original,
        kind: image ? 'image' : 'video', normalized: usable, sampled: false,
        ...(duration !== null ? {sourceDurationSeconds:duration} : {}),
        maxDimension: image ? quality.image : quality.video });
    }
    writeFileSync(join(folder, 'metadata.json'), JSON.stringify(results, null, 2) + '\n');
    progress("normalize", "Normalization completed", {completed:files.length,total:files.length});
    console.log(JSON.stringify({ status: 'PASS', profile: 'markcut-vision-normalized-v1', usage: 'vision-understanding-only', inputQuality:quality.name, files }));
    return;
  }
  // The required orientation evidence is appended even to caller prompt overrides.
  for (const name of ["image-perception", "video-perception"]) {
    prompts.set(name, getPrompt(prompts, name) + "\n\n" + orientationInstructions);
  }
  if (doLabel) {
    // Full pipeline with interactive labeling
    await runFullPipeline(folder, prompts, context, pickSet, vttSampleInterval, skipSTT, dryRun, progress, quality);
  } else {
    // Default: full pipeline without labeling (extract → normalize → percept → segments)
    const metadataPath = join(folder, "metadata.json");
    if (!existsSync(metadataPath)) {
      await runMetadataMode(folder, pickSet, false, progress);
    }
    if (!existsSync(metadataPath) || Object.keys(JSON.parse(readFileSync(metadataPath, "utf-8"))).length === 0) {
      emitError("No media files found — nothing to process.");
      return;
    }
    if (dryRun) {
      emitInfo(`Dry run: pick=${[...pickSet].join(",") || "all"}. No AI request was submitted.`);
      return;
    }
    await runNormalizeAndPercept(folder, metadataPath, prompts, context, pickSet, vttSampleInterval, skipSTT, progress, quality);
  }
}

// ═════════════════════════════════════════════════════════════════════════
// Exported for testing
// ═════════════════════════════════════════════════════════════════════════

export {
  extractOriginalSegment,
  runITT,
  runInference,
  extractMetadata,
  scanMedia,
  buildPreviewTree,
  mergeLabelsIntoMetadata,
  buildMergedCues,
  parseVTT,
  loadPrompts,
  substituteTemplate,
  shQuote,
  normalizePerception,
  extractRawText,
  stripThinkBlocks,
  looseJSONParse,
  formatTime,
  timeToSeconds,
};

// Direct execution
if (process.argv[1] && process.argv[1].includes("src/vision/cli.mjs")) {
  main(process.argv).catch((e) => { emitError(e.message); process.exit(1); });
}
