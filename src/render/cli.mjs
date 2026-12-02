#!/usr/bin/env node
/**
 * CLI entry point for the Remotion engine.
 *
 * Pipeline:
 *   .md ──[parse]──▶ descriptive ──[resolve]──▶ resolved ──[compile]──▶ stream tree ──[render]──▶ MP4
 *                                        (TTS/STT/durations)
 */
import { execSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, rmSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { templateArguments } from "../cli-profile.mjs";
import { logMode, progressReporter, renderMilestones } from "../cli-progress.mjs";
import { googleMapErrorLine, nativeMapMissingKey } from "./google-map-health.mjs";
import {
  DEFAULT_TTS_CLI, DEFAULT_STT_CLI, DEFAULT_TTI_CLI, DEFAULT_TTV_CLI,
  DEFAULT_ITT_CLI, DEFAULT_VTT_CLI, DEFAULT_AGENT_CLI, DEFAULT_EDIT_CLI,
  args, PROFILE_PATH, VISION_QUEUE,
} from "../config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, "../..");

/** Print an error message to stderr. */
function emitError(msg) { console.error(`❌ ${msg}`); }

/** Print a warning message to stderr. */
function emitWarn(msg) { console.error(`⚠️  ${msg}`); }

/** Print a success message to stderr. */
function emitSuccess(msg) { console.error(`✅ ${msg}`); }

/** Print an info message (stderr, always visible). */
function emitInfo(msg) { console.error(msg); }

function usage() {
  console.log(`
markcut CLI — Markdown/JSON → video pipeline

npx @lalalic/markcut <command> [options]

global options:
  --log '["command","{phase}","{message}","{completed}","{total}"]'  Invoke an optional progress command (no shell)
  --dev                                Use development build (unminified React error messages)
  --show-clis                          Print effective CLI templates and exit
  --profile <name|file.json>            Select a built-in (default, prototype) or trusted local profile

  --tti <template>                     Override default TTI CLI template
  --tts <template>                     Override default TTS CLI template
  --stt <template>                     Override default STT CLI template
  --ttv <template>                     Override default TTV CLI template
  --itt <template>                     Override default ITT CLI template
  --vtt <template>                     Override default VTT CLI template
  --agent <template>                   Override default agent CLI template
  --edit-cli <template>                Override default edit agent CLI template

  --help                               Show this help

Commands:

  recipes [list|show <recipe-id>]      Browse Markcut native + installed Shotcraft recipes
    --json                            JSON catalog for agents and scripts
    --source markcut|shotcraft        Filter by recipe owner
    --category <name>                 Filter by category (e.g. map, camera)
    --search <text>                   Search by intent or motion

  verify <file>                         Parse + validate descriptive file\n  timeline <video.md>                   Read authored timeline and inline evidence as JSON

  vision-preview <metadata.json> --output <review.md>
                                      Convert Vision metadata to a source-playback review with built-in metadata view

  inspect <video.md> --audio [--output <directory>] [--mix-plan <json>]
                                      Read-only audio timeline report (local prepared media)
  inspect <video.md> --picture [--at <seconds,...>] [--output <directory>]
                                      Render selected real frames and inspect source framing and pixel statistics
  inspect <source-media> --spatial --at <source-seconds,...> [--output <file.json>] [--input-quality low|medium|high|original]
                                      Infer sampled source subject boxes on demand (up to 24 timestamps)
  inspect <audio> --music [--output <file.json>] [--refresh]
                                      Offline music beat/onset/energy profile

  preview <file.json|.md>               Open player with live preview
    --delivery event                 Headless human review via Neo Mobile (requires .md)
    --event-template <file.json>     Relay task.interactive_decision envelope from current Task
    (No phone URL)                  Neo Master stores and notifies through APNs
    --title <text>                   Optional title displayed in Review Inbox
    --group-id <id>                  Stable video group; later revisions supersede earlier ones
    --request-id <uuid>              Stable mobile request UUID for retry after uncertain ACK
    --timeout-ms <n>                 Compilation timeout (default 300000)
    --label                           Open label input overlay
    --storyboard                      Fast structure preview: replaces TTI/TTV prompt
                                    nodes with <StoryboardSlot> placeholders and
                                    script nodes with <StoryboardCaption> overlays.
                                    Skips slow generation (TTI/TTV/STT).
                                      Implies --edit so you can reshape the story.
    --no-browser                      Skip opening browser automatically
    --port <num>                        Port for the player server (default: 3001)

  render <file.json|.md>                Resolve + compile + render to MP4
    --output <path>                     Output path (default: out/video.mp4)
    --verbose                           Report each frame to the optional progress callback

  vision <folder>                      Full pipeline: extract → normalize → percept → segments
    --normalize-only                 Produce lightweight Vision Understanding files without AI
    --input-quality low|medium|high|original  Input resolution (default: low)
    --label                            Add interactive labeling step before AI pipeline
    --itt-instruct / --vtt-instruct / --segment-instruct "text"  Scoped guidance (500 characters each)

  spots --waypoints "lat,lng;..."      Discover POIs along a route (Directions + Places API)
    --travelMode DRIVING               DRIVING | WALKING | BICYCLING (default DRIVING)
    --limit 8                          Max spots after ranking
    --photos                           Attach a static-map thumbnail per spot
    --markdown                         Print waypoints:[...] markdown to stderr
    --prompts-file <path>              Path to prompts markdown file (default: vision_prompts.md)
    --vtt-sample-interval <n>          Sample one video frame every N seconds (default: 5)
    --skip-stt                         Skip speech-to-text for videos
    --dry-run                          Show what would be processed without running AI
    --show-prompts                     Print the prompts file and exit
    --<prompt-name> "text"             Override any prompt template from vision_prompts.md
`);
}


/** Render a stream tree and deliver frame progress only through the callback. */
function renderOne(streamTree, outputPath, verbose, publicDir, progress) {
  const tmpProps = join(ROOT, ".tmp", "render-stream.json");
  mkdirSync(dirname(tmpProps), { recursive: true });
  writeFileSync(tmpProps, JSON.stringify({ root: streamTree }));

  mkdirSync(dirname(outputPath), { recursive: true });

console.log(`\n▶ Rendering → ${outputPath}`);

  return new Promise((resolvePromise, reject) => {
    // Pass NODE_ENV=development to get unminified React error messages (--dev flag)
    const spawnOpts = { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] };
    // args is imported from config.mjs — check dev flag there
    if (args.dev) {
      spawnOpts.env = { ...process.env, NODE_ENV: "development" };
    }
    // Serve local media (TTS, subtitles, images) from the .markcut base dir.
    const renderArgs = ["remotion", "render", "Root", outputPath, "--props", tmpProps, "--config", "remotion.config.ts"];
    if (publicDir) renderArgs.push("--public-dir", publicDir);
    // ThreeCanvas needs a WebGL-capable Chromium backend for deterministic MP4.
    const has3D = (node) => node?.type === "model3d" ||
      (Array.isArray(node?.children) && node.children.some(has3D));
    if (has3D(streamTree)) renderArgs.push("--gl=angle");

    const proc = spawn("npx", renderArgs, spawnOpts);

    const reportFrames = renderMilestones(progress, verbose);
    const lineBuffers = ["", ""];
    let googleMapFailure = "";
    let renderFailure = "";

    // Parse "Rendered X/Y, time remaining: ..." or "Rendered X/Y" lines
    const progressRe = /^Rendered\s+(\d+)\/(\d+)/;

    const readLines = (chunk, stream) => {
      lineBuffers[stream] += chunk.toString();
      const lines = lineBuffers[stream].split(/[\r\n]+/);
      lineBuffers[stream] = lines.pop() || "";
      for (const line of lines) {
        if (!line) continue;
        if (!googleMapFailure) googleMapFailure = googleMapErrorLine(line);
        const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"").trim();
        if (!renderFailure && /^(?:[A-Za-z]*Error)[: ]+\S/.test(clean)) renderFailure = clean.slice(0,500);

        const match = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,"").trimStart().match(progressRe);
        if (match) {
          const currentFrame = parseInt(match[1], 10);
          const totalFrames = parseInt(match[2], 10);

          reportFrames(currentFrame, totalFrames);
          continue;
        }
        if (/^Bundling\s+\d+%/i.test(clean)) continue;
        // Remotion's informational progress is not a diagnostic stream.
        // Keep actual warning/error messages, including provider failures.
        if (googleMapErrorLine(line) || /(?:^|\s)(?:error|warning|warn|failed)[:\s]/i.test(clean))
          console.error(line);
      }
    };
    proc.stderr.on("data", chunk => readLines(chunk, 1));
    proc.stdout.on("data", chunk => readLines(chunk, 0));

    proc.on("error", (err) => {
      reject(err);
    });

    proc.on("close", (code) => {
      for (let i=0;i<lineBuffers.length;i++) {
        if (lineBuffers[i]) readLines("\n", i);
      }
      if (code === 0 && googleMapFailure) {
        rmSync(outputPath,{force:true}); // A valid MP4 container with failed Google maps is NOT a valid video.
        reject(new Error(`Google Maps rendering failed: ${googleMapFailure}`));
      } else if (code === 0) {
        console.log(`✓ ${outputPath}`);
        resolvePromise();
      } else {
        reject(new Error(renderFailure || `Remotion exited with code ${code}`));
      }
    });
  });
}

async function main() {
  const mode = logMode(process.argv.slice(2));
  const progress = progressReporter(mode);
  if (!args.command || args.command === "help" || args.command === "--help") {
    usage();
    process.exit(0);
  }

  // --show-clis works as a command or a flag
  if (args.showClis || args.command === "--show-clis") {
    console.log(`Default CLI${PROFILE_PATH ? ` (profile: ${PROFILE_PATH})` : ""}
tti=${DEFAULT_TTI_CLI}

ttv=${DEFAULT_TTV_CLI || "(empty — falls back to TTI + ffmpeg to produce a 3s MP4)"}

tts=${DEFAULT_TTS_CLI}

stt=${DEFAULT_STT_CLI}

itt=${DEFAULT_ITT_CLI}

vtt=${DEFAULT_VTT_CLI || "(empty — uses ITT via frame extraction)"}

agent=${DEFAULT_AGENT_CLI}

edit=${DEFAULT_EDIT_CLI}

visionQueue=${JSON.stringify(VISION_QUEUE)}`);
    process.exit(0);
  }

  if(args.command==="inspect" && args.inputQuality!==undefined && !args.spatial)throw Error("--input-quality applies to spatial inspect only");
  if (args.command === "inspect" && args.spatial) {
    if (!args.file || !args.pictureAt || args.picture || args.audio || args.music ||
        args.mixPlan !== undefined || args.variant.length) {
      emitError("Usage: markcut inspect <source-media> --spatial --at <source-seconds,...> [--output <file.json>] [--input-quality low|medium|high|original]");
      process.exit(1);
    }
    try {
      const {inspectSpatial} = await import("../inspect/spatial.mjs");
      const {inputQuality}=await import("../vision/input-quality.mjs");
      console.log(JSON.stringify(await inspectSpatial(resolve(args.file),args.pictureAt,args.output ? resolve(args.output) : undefined,progress,inputQuality(args.inputQuality))));
    } catch(error) { emitError(error.message); process.exit(1); }
    return;
  }

  if (args.command === "inspect" && args.picture) {
    if (!args.file?.endsWith(".md") || args.audio || args.music || args.mixPlan !== undefined || args.variant.length) {
      emitError("Usage: markcut inspect <video.md> --picture [--at <seconds,...>] [--output <directory>]");
      process.exit(1);
    }
    try {
      const {inspectPicture} = await import("../inspect/picture.mjs");
      console.log(JSON.stringify(await inspectPicture(resolve(args.file), args.output ? resolve(args.output) : undefined, args.pictureAt, progress)));
    } catch(err) { emitError(err.message); process.exit(1); }
    return;
  }

  if (args.command === "inspect") {
    if(args.music){
      if(!args.file||args.audio||args.mixPlan!==undefined){emitError("Usage: markcut inspect <audio> --music [--output <file.json>] [--refresh]");process.exit(1);}
      try{
        const {inspectMusic}=await import("../inspect/music.mjs");
        console.log(JSON.stringify(inspectMusic(resolve(args.file),args.output?resolve(args.output):undefined,args.refresh)));
      }catch(err){emitError(err.message);process.exit(1);}
      return;
    }
    if (!args.file || !args.audio) { emitError("Usage: markcut inspect <video.md> --audio [--output <directory>] [--mix-plan <json>]"); process.exit(1); }
    progress("inspect", "Inspecting audio timeline");
    const {inspectAudio} = await import("../inspect/audio.mjs");
    try { console.log(JSON.stringify(await inspectAudio(resolve(args.file), args.output ? resolve(args.output) : undefined, args.mixPlan===undefined?undefined:JSON.parse(args.mixPlan)))); }
    catch (err) { emitError(err.message); process.exit(1); }
    return;
  }

  if (args.command === "vision") {
    const { main: visionMain } = await import("../vision/cli.mjs");
    await visionMain(process.argv);
    process.exit(0);
  }

  if (args.command === "spots") {
    await import("../spots/cli.mjs");  // self-executing top-level script
    process.exit(0);
  }

  if (args.command === "preview") {
    // --storyboard implies --edit: show story structure fast (prompts as
    // placeholder components) and let user chat to reshape before generation.
    if (args.storyboard) args.edit = true;

    // Auto-detect: markdown files must use the player server (not Remotion Studio)
    const isMarkdown = args.file?.endsWith(".md");
    if (isMarkdown && !args.edit && !args.label) {
      args.edit = true;
    }

    if (args.label || args.edit) {
      const playerServer = join(__dirname, "..", "player", "server.mjs");
      if (!existsSync(playerServer)) {
        console.error("Player server not found at", playerServer);
        process.exit(1);
      }
      const labelFlag = args.label ? "--label" : "";
      const editFlag = args.edit ? "--edit" : "";
      const storyboardFlag = args.storyboard ? "--storyboard" : "";
      const portFlag = `--port=${args.port || 3001}`;
      const fileFlag = args.file || join(ROOT, "video.json");
      const port = args.port || 3001;
      // Pass variant flags to the server
      const variantFlags = args.variant.map(v => `--variant=${v}`);
      const serverArgs = [playerServer, resolve(fileFlag), labelFlag, editFlag, storyboardFlag, portFlag, ...variantFlags].filter(Boolean);
      const child = spawn("node", [...serverArgs, ...templateArguments(args.cliOverrides)], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"], env: {...process.env, ...(PROFILE_PATH ? {MARKCUT_PROFILE:PROFILE_PATH} : {})} });
      let serverReady = false;
      let stdoutBuffer = "";
      // Forward stdout and open browser once server is ready
      if (child.stdout) {
        child.stdout.on("data", (chunk) => {
          process.stdout.write(chunk);
          if (!serverReady && !args.noBrowser) {
            stdoutBuffer += chunk.toString();
            if (stdoutBuffer.includes("Player ready")) {
              serverReady = true;

              try {
                execSync(`open http://localhost:${port}`, { stdio: "ignore" });
              } catch {}
            }
          }
        });
      }
      child.on("exit", (code) => process.exit(code ?? 0));
      // Keep running until killed
      process.on("SIGINT", () => { child.kill(); process.exit(0); });
      process.on("SIGTERM", () => { child.kill(); process.exit(0); });
      return;
    }

    // Default: open Remotion Studio (JSON files only)
    const propsFlag = args.file ? `--props="${resolve(args.file)}"` : "";
    const forceNewFlag = args.forceNew ? "--force-new" : "";
    const cmd = `npx remotion studio --config=remotion.config.ts ${propsFlag} ${forceNewFlag}`;
    execSync(cmd, { cwd: ROOT, stdio: "inherit" });
    process.exit(0);
  }

  if (args.command === "render") {
    progress("render", "Preparing render");
    let streamTree;
    let rawInput = "";
    let renderPublicDir;  // .markcut base dir → Remotion publicDir for local media

    if (args.file) {
      const filePath = resolve(args.file);
      const raw = readFileSync(filePath, "utf-8");
      rawInput = raw;

      // Helper: all generated artifacts live under .markcut/generated/
      function generatedDir(filePath, sub) {
        return join(dirname(filePath), ".markcut", "generated", sub);
      }

      // Helper: per-variant output directory for subtitles and variant-specific artifacts
      function variantDir(filePath) {
        const base = dirname(filePath);
        const basename = filePath.split("/").pop().replace(/\.[^.]+$/, "");
        const variantLabel = args.variant && args.variant.length > 0 ? args.variant.join("-") : "";
        return variantLabel
          ? join(base, ".markcut", basename, variantLabel)
          : join(base, ".markcut", basename);
      }

      // Helper: resolve variants from the parsed descriptive root
      async function resolveWithVariants(descriptive, options) {
        const { resolveVariantOverrides, compileDescriptiveRoot, resolveAll } = await import("../player/pipeline.mjs");
        const { parseMarkdownVariants } = await import("../player/pipeline.mjs");

        let resolved = descriptive;

        // If variants are specified, apply variant-prefixed overrides
        if (args.variant && args.variant.length > 0) {
          // Also apply root config overrides from variant sections
          const parsed = parseMarkdownVariants(raw);
          const variantRoot = parsed.variants.get(args.variant[0]);
          if (variantRoot) {
            // Merge variant root config into base (tts, stt, width, height, etc.)
            const { variant, children: _, ...configOverrides } = variantRoot;
            resolved = { ...resolved, ...configOverrides };
          }
          // Apply leaf-level variant overrides (zh-src → src, etc.)
          resolved = resolveVariantOverrides(resolved, args.variant);
        }

        const final = await resolveAll(resolved, options);
        return compileDescriptiveRoot(final, {googleMapsApiKey:process.env.GOOGLE_MAPS_API_KEY});
      }

      if (filePath.endsWith(".md")) {
        const { parseMarkdownVariants } = await import("../player/pipeline.mjs");
        const fileDir = dirname(filePath);
        const parsed = parseMarkdownVariants(raw);
        streamTree = await resolveWithVariants(parsed.base, {
          sourcePath: filePath,
          baseDir: fileDir,
          scriptOutputDir: generatedDir(filePath, "tts"),
          mediaOutputDir: generatedDir(filePath, "media"),
          includeOutputDir: generatedDir(filePath, "includes"),
          subtitleOutputDir: variantDir(filePath),
        });
        // Serve the source .md folder as Remotion's public dir (the "default
        // root"): every asset in the JSON is md-folder-relative, so paths like
        // .markcut/generated/... and assets/... resolve via staticFile.
        renderPublicDir = fileDir;
      } else {
        const parsed = JSON.parse(raw);
        const root = parsed.root ?? parsed;
        const { isDescriptiveRoot, resolveAndCompile } = await import("../player/pipeline.mjs");
        if (isDescriptiveRoot(root)) {
          const fileDir = dirname(filePath);
          streamTree = await resolveAndCompile(root, {
            sourcePath: filePath,
            baseDir: fileDir,
            scriptOutputDir: generatedDir(filePath, "tts"),
            mediaOutputDir: generatedDir(filePath, "media"),
            includeOutputDir: generatedDir(filePath, "includes"),
            subtitleOutputDir: variantDir(filePath),
          });
          renderPublicDir = fileDir;
        } else {
          streamTree = root;
        }
      }
    } else {
      console.error("Error: provide a stream tree file (.json or .md)");
      process.exit(1);
    }

    // Bundle the ```js imports``` component block (the preview server does this
    // post-compile; the render CLI must do it too, otherwise jsx components are
    // unregistered and slides render as unstyled raw text).
    if (!streamTree.imports) {
      const fenceMatch = rawInput.match(/^(```|~~~)\s*js imports\s*\n([\s\S]*?)^\1\s*$/m);
      const rawSource = fenceMatch ? fenceMatch[2] : (streamTree.importsBlock ?? null);
      if (rawSource && rawSource.trim()) {
        const { parseImportsBlock, extractDependencySpecs } = await import("../player/pipeline.mjs");
        const { bundleFromEntries } = await import("../player/bundler.mjs");
        const entries = parseImportsBlock(rawSource);
        const extraSpecs = extractDependencySpecs(rawSource);
        const bundleDir = join(ROOT, ".tmp", "component-bundle");
        mkdirSync(bundleDir, { recursive: true });
        const bundle = await bundleFromEntries(entries, extraSpecs, rawSource, bundleDir);
        if (bundle.url) {
          // Remotion fetches modules from its publicDir, not absolute host paths.
          // Stage this cached bundle alongside the Markdown's generated media.
          const bundleName = bundle.url.split("/").pop();
          const publicDir = renderPublicDir || join(ROOT, "public");
          const relativeBundle = join(".markcut", "generated", "components", bundleName);
          const target = join(publicDir, relativeBundle);
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(join(bundleDir, bundleName), target);
          streamTree.imports = relativeBundle;
          console.log(`  \u2705 components \u2192 ${bundle.exports.join(", ")}`);
        }
      }
    }

    // Guard: every local asset must be relative to the source folder (the
    // render publicDir). Absolute paths or ".." escapes would 404 in Remotion
    // (staticFile serves --public-dir), so fail fast with actionable errors.
    if (renderPublicDir) {
      const { validateAssetsRelative, validateLocalAssetsExist } = await import("./validate-assets.mjs");
      const assetErrors = validateAssetsRelative(streamTree, renderPublicDir);
      if (assetErrors.length > 0) {
        for (const e of assetErrors) emitError(e);
        emitError(
          `Aborting render: ${assetErrors.length} asset(s) not relative to baseDir ` +
          `(${renderPublicDir}). Fix the source or re-run resolve, then retry.`
        );
        process.exit(1);
      }
    }

    // A Maps JS node must carry a valid key in its compiled props before Remotion starts.
    // Otherwise Chrome may report ApiProjectMapError yet encode a superficially valid MP4.
    if (nativeMapMissingKey(streamTree,process.env.GOOGLE_MAPS_API_KEY)) throw new Error("Google Maps view requires GOOGLE_MAPS_API_KEY; refusing an invalid map render");
    const output = args.output ? resolve(args.output) : join(ROOT, "out", "video.mp4");
    progress("render", "Starting video render");
    await renderOne(streamTree, output, args.verbose, renderPublicDir, progress);
    progress("render", "Video render completed");

    console.log("\n✅ Render complete.");
    process.exit(0);
  }

/** Check if any audio node in the tree has a script field (needs TTS). */
function hasScript(root) {
  let found = false;
  function walk(nodes) {
    for (const n of nodes) {
      if (n.type === "audio" && n.script) { found = true; return; }
      if (n.children) walk(n.children);
    }
  }
  walk(root.children);
  return found;
}

  if (args.command === "verify") {
    progress("verify", "Validating input document");
    const errors = [];
    const warnings = [];

    if (!args.file) {
      emitError("No input file provided. Usage: markcut verify <file.json|.md>");
      process.exit(1);
    }

    const filePath = resolve(args.file);
    if (!existsSync(filePath)) {
      emitError(`File not found: ${filePath}`);
      process.exit(1);
    }

    const raw = readFileSync(filePath, "utf-8");
    const isMarkdown = filePath.endsWith(".md");

    emitInfo(`File: ${filePath}`);
    emitInfo(`Format: ${isMarkdown ? "Markdown" : "JSON"}`);

    if (isMarkdown) {
      try {
        const {collectPreviewDocuments}=await import("../player/preview-documents.mjs");
        collectPreviewDocuments(filePath,raw);
      } catch(e) { emitError("Preview documents: "+e.message);process.exit(1); }
    }
    const { compileDescriptiveRoot, parseMarkdownDescriptive, parseMarkdownVariants, parseImportsBlock, resolveMediaDurations } = await import("../player/pipeline.mjs");

    try {
      let descriptive, needsTti, needsTtv;
      if (isMarkdown) {
        descriptive = parseMarkdownDescriptive(raw);

        // Check if content accidentally went into a variant section
        // (happens when root heading is e.g. "# My Movie" instead of "# video")
        const hasChildren = (descriptive.children?.length ?? 0) > 0;
        if (!hasChildren) {
          const variantResult = parseMarkdownVariants(raw);
          const variantNames = [...variantResult.variants.keys()];
          const variantChildren = variantNames.filter(n => (variantResult.variants.get(n)?.children?.length ?? 0) > 0);
          if (variantChildren.length > 0) {
            warnings.push(
              `No scenes found in the main section (use '# video' as the root heading). ` +
              `Content appears in variant section(s): ${variantChildren.join(", ")}`,
            );
          }
        }
      } else {
        const parsed = JSON.parse(raw);
        const root = parsed.root ?? parsed;

        if (root.type === "root" && root.isSeries !== undefined && !root.layout) {
          emitError("This looks like a compiled stream tree, not a descriptive file. Use 'markcut render' to render a compiled tree.");
          process.exit(1);
        }
        descriptive = root;
      }

      // ── Check 1: JSX components referenced in imports ──────────────────
      const importedNames = new Set(
        descriptive.importsBlock
          ? parseImportsBlock(descriptive.importsBlock).map((e) => e.name)
          : [],
      );

      function walk(nodes) {
        for (const n of nodes) {
          if (n.type === "component" && n.jsx) {
            const tagRe = /<\s*([A-Z][a-zA-Z0-9_.]*)/g;
            let m;
            while ((m = tagRe.exec(n.jsx)) !== null) {
              const tag = m[1];
              if (!importedNames.has(tag)) {
                errors.push(`Component "${tag}" used in jsx but not found in imports`);
              }
            }
          }
          if (n.children) walk(n.children);
        }
      }
      walk(descriptive.children);

      // ── Check media prompt needs ────────────────────────────────────────
      needsTti = false;
      needsTtv = false;
      function walkMedia(nodes) {
        for (const n of nodes) {
          if (n.type === "image" && n.prompt && !n.src) needsTti = true;
          if (n.type === "video" && n.prompt && !n.src) needsTtv = true;
          if (n.children) walkMedia(n.children);
        }
      }
      walkMedia(descriptive.children);

      // GLB/GLTF is a renderer contract, not a media-generation prompt.
      // Fail verify before reaching Remotion for unsupported USDZ and typos.
      function verifyModels(nodes) {
        for (const n of nodes || []) {
          if (n.type === "model3d") {
            if (typeof n.src !== "string" || !/\.(glb|gltf)(?:[?#].*)?$/i.test(n.src))
              errors.push('model3d requires a .glb or .gltf src (USDZ must be converted to GLB)');
            if (n.motion && !["none", "turntable", "orbit"].includes(n.motion))
              errors.push('model3d motion must be none, turntable, or orbit');
          }
          if (n.children) verifyModels(n.children);
        }
      }
      verifyModels(descriptive.children);

      // ── Check: all assets relative to baseDir ───────────────────────────
      // Every local asset must be a path relative to the source file's folder
      // (the render publicDir). Absolute paths, "/..." and ".." escapes would
      // 404 in render / break media in preview.
      {
        const { validateAssetsRelative, validateLocalAssetsExist } = await import("./validate-assets.mjs");
        const baseDir = dirname(filePath);
        // Descriptive trees: include.src may point outside baseDir legitimately
        // (it is compiled against its own baseDir, then relativized).
        for (const e of validateAssetsRelative(descriptive, baseDir, { skipIncludeSrc: true })) {
          errors.push(e);
        }
        if (errors.length === 0) {
          errors.push(...validateLocalAssetsExist(descriptive, baseDir, { skipIncludeSrc: true }));
        }
      }

      // ── Results ─────────────────────────────────────────────────────────
      for (const w of warnings) emitWarn(w);
      if (errors.length > 0) {
        for (const e of errors) emitError(e);
        process.exit(1);
      }

      // Validate explicit local retiming before rendering.
      const timed = await resolveMediaDurations(descriptive, {baseDir: dirname(filePath), explicitOnly: true});
      const compiled = compileDescriptiveRoot(timed);
      emitSuccess(`Valid`);
      process.exit(0);

    } catch (err) {
      emitError(err.message);
      process.exit(1);
    }
  }

  if (args.command === "resolve") {
    progress("parse", "Reading resolve input");
    if (!args.file) {
      emitError("No input file provided. Usage: markcut resolve <file.json|.md> --output <path>");
      process.exit(1);
    }
    if (!args.output) {
      emitError("--output path is required. Usage: markcut resolve <file> --output <path>");
      process.exit(1);
    }

    const filePath = resolve(args.file);
    if (!existsSync(filePath)) {
      emitError(`File not found: ${filePath}`);
      process.exit(1);
    }

    const raw = readFileSync(filePath, "utf-8");
    const isMarkdown = filePath.endsWith(".md");


    const { resolveAndCompile, resolveAndCompileMarkdown, compileDescriptiveRoot, parseMarkdownDescriptive } = await import("../player/pipeline.mjs");

    const baseDir = dirname(filePath);
    const baseOpts = {
      onProgress:progress,
      sourcePath: filePath,
      baseDir,
      scriptOutputDir: args.scriptOutputDir || join(baseDir, "assets", "tts"),
      mediaOutputDir: args.mediaOutputDir || join(baseDir, "assets", "media"),
    };

    try {
      let result;
      let isCompiled = false;

      if (isMarkdown) {
        if (args.compile) {
          result = await resolveAndCompileMarkdown(raw, baseOpts);
          isCompiled = true;
        } else {
          const descriptive = parseMarkdownDescriptive(raw);
          const { resolveAll } = await import("../player/pipeline.mjs");
          result = await resolveAll(descriptive, baseOpts);
        }
      } else {
        const parsed = JSON.parse(raw);
        const root = parsed.root ?? parsed;
        const { isDescriptiveRoot } = await import("../player/pipeline.mjs");

        if (root.type === "root" && root.isSeries !== undefined && !root.layout) {
          result = root;
          isCompiled = true;
        } else if (isDescriptiveRoot(root)) {
          if (args.compile) {
            result = await resolveAndCompile(root, baseOpts);
            isCompiled = true;
          } else {
            const { resolveAll } = await import("../player/pipeline.mjs");
            result = await resolveAll(root, baseOpts);
          }
        } else {
          result = root;
        }
      }

      const output = resolve(args.output);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, JSON.stringify(result, null, 2));
      progress("resolve", "Resolved output written");
      emitSuccess(`Resolved → ${output}`);
      process.exit(0);
    } catch (err) {
      emitError(`Resolve failed: ${err.message}`);
      process.exit(1);
    }
  }

  if (args.command === "compile") {
    progress("parse", "Reading compile input");
    if (!args.file) {
      emitError("No input file provided. Usage: markcut compile <file.json|.md> --output <path>");
      process.exit(1);
    }
    if (!args.output) {
      emitError("--output path is required. Usage: markcut compile <file> --output <path>");
      process.exit(1);
    }

    const filePath = resolve(args.file);
    if (!existsSync(filePath)) {
      emitError(`File not found: ${filePath}`);
      process.exit(1);
    }

    const raw = readFileSync(filePath, "utf-8");
    const isMarkdown = filePath.endsWith(".md");


    const { compileDescriptiveRoot, parseMarkdownDescriptive } = await import("../player/pipeline.mjs");

    try {
      let descriptive;
      if (isMarkdown) {
        descriptive = parseMarkdownDescriptive(raw);
      } else {
        const parsed = JSON.parse(raw);
        const root = parsed.root ?? parsed;
        if (root.type === "root" && root.isSeries !== undefined && !root.layout) {
          emitError("Input is already a compiled stream tree. Use --output to save, or pass a descriptive file.");
          process.exit(1);
        }
        descriptive = root;
      }

      progress("compile", "Compiling stream tree");
      const compiled = compileDescriptiveRoot(descriptive);
      const output = resolve(args.output);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, JSON.stringify(compiled, null, 2));
      progress("compile", "Compiled output written");
      emitSuccess(`Compiled → ${output}`);
      process.exit(0);
    } catch (err) {
      emitError(`Compile failed: ${err.message}`);
      process.exit(1);
    }
  }

  console.error(`Unknown command: ${args.command}`);
  usage();
  process.exit(1);
}

if (process.argv[1] && process.argv[1].endsWith("cli.mjs")) {
  main().catch((e) => {
    console.error("Error: " + String(e?.message ?? e).replace(/\s+/g," ").slice(0,600));
    process.exit(1);
  });
}
