import { createHash } from "node:crypto";
import { PROFILE_CACHE_KEY } from "../config.mjs";
import { mkdir, writeFile, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { access, readFile } from "node:fs/promises";
import { constants as fsConstants, readFileSync, existsSync } from "node:fs";
import { isAbsolute, extname, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPreviewBridgeScript } from "./bridge.mjs";
import { externalizePreviewMedia, publicOrigin, resolveMountedFile, resolvePreviewPath, publishPlayerBundle, publishCompiledCache, prunePublishedCache, versionPreviewMedia, EXPORT_ROOT } from "./remote-assets.mjs";
import {fingerprintInputs} from "./source-fingerprint.mjs";
import {loadEditorDecision,editorDecisionToMarkdown} from "../editor-decision/index.mjs";

export const TOOL_NAME = "markcut.preview";
// One source of truth for preview resources. Every historical version (and
// the versionless alias) serves the same current UI and player bundle.
// Increment the version only to bypass clients that cache an already-open UI.
export const PREVIEW_VERSION_NUMBER = 59;
export const RESOURCE_URI = `ui://markcut/video-preview-v${PREVIEW_VERSION_NUMBER}.html`;
export const STABLE_RESOURCE_URI = "ui://markcut/video-preview.html";
const PREVIEW_VERSION = `v${PREVIEW_VERSION_NUMBER}`;
export const LEGACY_RESOURCE_URIS = [
  STABLE_RESOURCE_URI,
  ...Array.from({length: PREVIEW_VERSION_NUMBER - 1}, (_, index) =>
    `ui://markcut/video-preview-v${index + 1}.html`),
];
export const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
// Google Maps JS loads libraries, tiles and Routes RPCs from these HTTPS origins.
// The MCP app sandbox enforces the declared domains; native localhost does not.
export const MAPS_CSP_DOMAINS = Object.freeze([
  "https://maps.googleapis.com",
  "https://maps.gstatic.com",
  "https://maps-api-v3.googleapis.com",
  "https://routes.googleapis.com",
]);
export function previewCsp() {
  return {
    connectDomains: [publicOrigin(), ...MAPS_CSP_DOMAINS],
    resourceDomains: [publicOrigin(), ...MAPS_CSP_DOMAINS],
    frameDomains: [],
  };
}
const moduleDir = dirname(fileURLToPath(import.meta.url));
const bundlePath = resolve(moduleDir,"remotion-app.bundle.js");
const pendingCompiles = new Map();
const activeCompilesByPath = new Map();
const KEEP = 10;

export function getPreviewMedia(contentHash) {
  if (!/^[a-f0-9]{64}$/.test(contentHash)) throw new Error("Invalid Markcut content hash");
  try {
    const compiled=versionPreviewMedia(JSON.parse(readFileSync(resolve(EXPORT_ROOT,"cache",contentHash+".json"),"utf8")));
    // A preview may include its independent, playable editorial-decision tree.
    // The existing app-only media tool returns both trees; no extra MCP tool.
    const sidecar=resolve(EXPORT_ROOT,"cache",contentHash+".editor-decisions.json");
    const editorDecisions=existsSync(sidecar)
      ? versionPreviewMedia(JSON.parse(readFileSync(sidecar,"utf8"))) : null;
    const variantsFile=resolve(EXPORT_ROOT,"cache",contentHash+".variants.json");
    const variants=existsSync(variantsFile)
      ? Object.fromEntries(Object.entries(JSON.parse(readFileSync(variantsFile,"utf8")))
          .map(([name,tree])=>[name,versionPreviewMedia(tree)])) : null;
    const documentsFile=resolve(EXPORT_ROOT,"cache",contentHash+".documents.json");
    const documents=existsSync(documentsFile)?JSON.parse(readFileSync(documentsFile,"utf8")):null;
    return {compiled,...(documents?{documents}:{}),...(variants?{variants}:{}),...(editorDecisions?{editorDecisions}:{})};
  } catch {throw new Error("Unknown or expired Markcut compiled scenes");}
}

export function previewResourceUri(contentHash) {
  return `${RESOURCE_URI}/${contentHash}`;
}

export function buildPreviewResourceResult(resourceUri = RESOURCE_URI) {
  return {
    ttlMs: 0,
    cacheScope: "private",
    contents: [{
      uri: resourceUri,
      mimeType: RESOURCE_MIME_TYPE,
      text: buildPreviewHtml(),
      _meta: {
        ui: {
          prefersBorder: true,
          csp: previewCsp(),
        },
      },
    }],
  };
}

export function validateMarkdownPath(value) {
  if (typeof value !== "string" || !isAbsolute(value)) {
    throw new Error("path must be an absolute filesystem path");
  }
  if (extname(value).toLowerCase() !== ".md") {
    throw new Error("path must point to a Markdown file (.md)");
  }
  return value;
}

export async function readPreviewAudio(path) {
  const markdown = await readFile(path, "utf8");
  const match = markdown.match(/^audio:\s*([^\r\n]+)\s*$/m);
  const filename = match ? match[1].trim() : `${basename(path, ".md")}.wav`;
  // Hidden generated Markdown has no implicit sibling audio; explicit audio
  // declarations still use the normal safe-local-filename validation.
  if (!match && filename.startsWith(".")) return {};
  if (!/^[\w. -]+\.(wav|mp3|m4a|ogg)$/i.test(filename) || filename.startsWith(".")) throw new Error("audio must be a local audio filename in the Markdown directory");
  const file = resolve(dirname(path), filename);
  try { await access(file, fsConstants.R_OK); } catch (e) { if (!match && e.code === "ENOENT") return {}; throw e; }
  const remote = resolveMountedFile(file);
  if (remote) return {audioSrc: file}; // Freeze mounted local audio into this immutable preview.
  const data = await readFile(file);
  if (data.length > 2 * 1024 * 1024) throw new Error("audio file exceeds 2 MB preview limit for unmounted media");
  const ext = filename.split(".").pop().toLowerCase();
  const mime = {wav:"audio/wav",mp3:"audio/mpeg",m4a:"audio/mp4",ogg:"audio/ogg"}[ext];
  return {audioSrc:`data:${mime};base64,${data.toString("base64")}`};
}

export function withPreviewAudio(compiled, audioSrc) {
  if (!audioSrc) return compiled;
  const root = compiled.root || compiled;
  const children = root.children || [];
  const duration = root.durationInSeconds || children.filter(child=>!child.isBackground).reduce((sum,child)=>sum+(child.durationInSeconds||child.duration||0),0);
  if (!duration) throw new Error('compiled preview has no duration for audio track');
  return {...compiled, ...(compiled.root ? {root:{...root,children:[...children,{id:'mcp-preview-audio',type:'audio',src:audioSrc,volume:1,isBackground:true,start:0,end:duration,duration,durationInSeconds:duration}]}} : {children:[...children,{id:'mcp-preview-audio',type:'audio',src:audioSrc,volume:1,isBackground:true,start:0,end:duration,duration,durationInSeconds:duration}]})};
}

async function atomicJson(path, value) {
  const temp = path + "." + process.pid + "." + Math.random().toString(16).slice(2) + ".tmp";
  await writeFile(temp, JSON.stringify(value, null, 2), {flag:"wx"});
  try { await rename(temp, path); }
  finally { await rm(temp, {force:true}); }
}

async function pruneCache(dir, indexFile, entries, currentHash) {
  const unique=[currentHash,...entries.filter(hash=>hash!==currentHash)];
  const kept=unique.slice(0,KEEP);
  const retired=unique.slice(KEEP);
  const index={latest:currentHash, entries:kept};
  await atomicJson(indexFile,index);
  // Only prune local entries that are not used by another variant index.
  for(const hash of retired) {
    const siblings=await readdir(resolve(dir,".."),{withFileTypes:true});
    let referenced=false;
    for(const folder of siblings) {
      if(!folder.isDirectory() || folder.name==="cache" || folder.name==="generated")continue;
      const variants=await readdir(resolve(dir,"..",folder.name),{withFileTypes:true}).catch(()=>[]);
      for(const variant of variants) {
        if(!variant.isDirectory())continue;
        const data=await readFile(resolve(dir,"..",folder.name,variant.name,"cache-index.json"),"utf8").catch(()=>"");
        try {if(JSON.parse(data).entries?.includes(hash))referenced=true;} catch{}
      }
    }
    if(!referenced){
      await rm(resolve(dir,hash+".json"),{force:true});
      await prunePublishedCache(hash);
    }
  }
}

export async function ensureVideoPreview(path, options = {}) {
  const validatedPath = validateMarkdownPath(resolvePreviewPath(path));
  await access(validatedPath, fsConstants.R_OK);
  const input=fingerprintInputs(validatedPath);
  const source=input.source.toString("utf8");
  const sourceHash=createHash("sha256").update(input.source).update("\0").update(JSON.stringify(input.assets)).digest("hex");
  const key=validatedPath+"\0"+sourceHash+"\0"+PROFILE_CACHE_KEY;
  if(pendingCompiles.has(key))return pendingCompiles.get(key);
  const prior=activeCompilesByPath.get(validatedPath)||Promise.resolve();
  const task=prior.catch(()=>{}).then(async()=>{
    const {parseMarkdownDescriptive,parseMarkdownVariants,resolveVariantOverrides,resolveAll,compileDescriptiveRoot}=await import("../player/pipeline.mjs");
    const report=typeof options.onProgress==="function" ? options.onProgress : ()=>{};
    report("checking-cache");
    const baseDir=dirname(validatedPath);
    const outputRoot=resolve(baseDir,".markcut");
    const generated=resolve(outputRoot,"generated");
    const dir=resolve(outputRoot,basename(validatedPath,".md"),"default");
    const cacheDir=resolve(outputRoot,"cache");
    const indexFile=resolve(dir,"cache-index.json");
    const audio=await readPreviewAudio(validatedPath);
    const sidecar=loadEditorDecision(validatedPath,source);
    const referencedAssets=input.assets;
    referencedAssets.sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    // Compilation generates random scene ids. Identity must be based on inputs,
    // not on non-semantic runtime ids, so unchanged files reuse identical cache.
    if(audio.audioSrc && audio.audioSrc.startsWith("/")){
      const info=await stat(audio.audioSrc);
      referencedAssets.push([audio.audioSrc,createHash("sha256").update(await readFile(audio.audioSrc)).digest("hex")]);
    }
    const hash=createHash("sha256").update(validatedPath).update("\0")
      .update(source).update("\0").update(JSON.stringify(referencedAssets)).update("\0").update(audio.audioSrc||"")
      .update("\0").update(process.env.GOOGLE_MAPS_API_KEY||"")
      .update("\0").update("map-footage-v4-custom-route-marker").update(PROFILE_CACHE_KEY ? "\0"+PROFILE_CACHE_KEY : "").digest("hex");
    const id=hash;
    let index={entries:[]};
    try {index=JSON.parse(await readFile(indexFile,"utf8"));} catch{}
    const cached=resolve(cacheDir,hash+".json");
    let finalCompiled;
    try {finalCompiled=JSON.parse(await readFile(cached,"utf8"));} catch{}
    if(!finalCompiled) {
    report("parsing-markdown");
    const descriptive=parseMarkdownDescriptive(source);
    report("resolving-assets-and-generating-media");
    const resolved=await resolveAll(descriptive,{
      sourcePath:validatedPath,baseDir,
      seed:parseInt(sourceHash.slice(0,8),16), // avoid rewriting original Markdown
      scriptOutputDir:resolve(generated,"tts"),
      mediaOutputDir:resolve(generated,"media"),
      includeOutputDir:resolve(generated,"includes"),
    });
    report("compiling-scenes");
    const compiled=compileDescriptiveRoot(resolved,{googleMapsApiKey:process.env.GOOGLE_MAPS_API_KEY});
    const withAudio=withPreviewAudio(compiled,audio.audioSrc);
    // Keep the live Google Maps stream when prerendering is unavailable.
    const {renderMapFootage}=await import("./map-footage.mjs");
    const footage=await renderMapFootage(withAudio,{
      generatedDir:resolve(generated,"map-footage",id),
      key:process.env.GOOGLE_MAPS_API_KEY,
      onProgress:report,
    });
    report("freezing-preview-assets");
    const external=externalizePreviewMedia(footage.compiled,id,publicOrigin(),baseDir);
    finalCompiled=versionPreviewMedia(external.compiled);
    await mkdir(cacheDir,{recursive:true});
    try {await writeFile(cached,JSON.stringify(finalCompiled,null,2),{flag:"wx"});}
    catch(error){if(error.code!=="EEXIST")throw error;}
    }
    // Source identities are immutable, but transport routes can improve (for
    // example, a later version adds preview proxies to old /files/ URLs).
    // Publish a new immutable transport variant when the scene tree changes.
    finalCompiled=versionPreviewMedia(finalCompiled);
    const currentSource=await readFile(validatedPath,"utf8");
    const current=fingerprintInputs(validatedPath,Buffer.from(currentSource));
    const currentHash=createHash("sha256").update(current.source).update("\0").update(JSON.stringify(current.assets)).digest("hex");
    if(currentHash!==sourceHash)
      throw new Error("Source changed during compilation; retry preview");
    // Publish every named Markdown variant alongside Original. These use the
    // same native override semantics as the local Previewer's --variant path.
    // They are ordinary playable videos, not separate markdown documents.
    const parsedVariants=parseMarkdownVariants(source);
    const variantTrees=Object.create(null);
    for(const [name,rootConfig] of parsedVariants.variants){
      // Only genuine named headings are variants; reject accidentally parsed
      // source text such as a literal backslash-n embedded in an H1.
      if(!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(name))continue;
      if(["default","editor-decisions","__proto__","constructor","prototype"].includes(name))
        throw new Error("Reserved Markcut video variant name: "+name);
      const {children:_unused,...overrides}=rootConfig;
      const authored={...parsedVariants.base,...overrides};
      const descriptive=resolveVariantOverrides(authored,[name]);
      report("compiling-variant:"+name);
      const resolved=await resolveAll(descriptive,{
        sourcePath:validatedPath,baseDir,
        seed:parseInt(sourceHash.slice(0,8),16),
        scriptOutputDir:resolve(generated,"tts"),
        mediaOutputDir:resolve(generated,"media"),
        includeOutputDir:resolve(generated,"includes"),
        variants:[name],
      });
      const built=compileDescriptiveRoot(resolved,{googleMapsApiKey:process.env.GOOGLE_MAPS_API_KEY});
      const mixed=withPreviewAudio(built,audio.audioSrc);
      const {renderMapFootage}=await import("./map-footage.mjs");
      const footage=await renderMapFootage(mixed,{
        generatedDir:resolve(generated,"map-footage",id+"-"+createHash("sha256").update(name).digest("hex").slice(0,12)),
        key:process.env.GOOGLE_MAPS_API_KEY,onProgress:report,
      });
      const published=externalizePreviewMedia(footage.compiled,id,publicOrigin(),baseDir);
      variantTrees[name]=versionPreviewMedia(published.compiled);
    }
    if(Object.keys(variantTrees).length){
      await mkdir(resolve(EXPORT_ROOT,"cache"),{recursive:true});
      await atomicJson(resolve(EXPORT_ROOT,"cache",hash+".variants.json"),variantTrees);
    }
    // The Editor Decision view is a separate real Markcut compilation, sharing
    // the same source footage but never replacing the authoritative video tree.
    let edlCompiledUrl;
    if(sidecar){
      report("compiling-editor-decisions");
      const edlMd=editorDecisionToMarkdown(validatedPath,sidecar.edl,source);
      const edlInput=parseMarkdownDescriptive(edlMd);
      const edlResolved=await resolveAll(edlInput,{
        sourcePath:validatedPath,baseDir,seed:parseInt(sourceHash.slice(0,8),16),
        scriptOutputDir:resolve(generated,"tts"),
        mediaOutputDir:resolve(generated,"media"),
        includeOutputDir:resolve(generated,"includes"),
      });
      const edlTree=compileDescriptiveRoot(edlResolved,{googleMapsApiKey:process.env.GOOGLE_MAPS_API_KEY});
      const edlPublished=externalizePreviewMedia(edlTree,id,publicOrigin(),baseDir);
      const edlFrozen=versionPreviewMedia(edlPublished.compiled);
      // Content-addressed output is for immutable preview storage only.
      // No EDL/video version-fingerprint comparison or synchronization gate.
      const edlHash=createHash("sha256").update(hash).update(JSON.stringify(sidecar.edl)).digest("hex");
      edlCompiledUrl=publishCompiledCache(edlHash,edlFrozen);
      await mkdir(cacheDir,{recursive:true});
      await atomicJson(resolve(EXPORT_ROOT,"cache",hash+".editor-decisions.json"),edlFrozen);
    }
    // Publish text snapshots before the revision pointer, not live file URLs.
    if(input.documents.length){
      // A companion edited during a long variant/EDL compilation must not be
      // published under the older content hash.
      const latest=fingerprintInputs(validatedPath);
      if(createHash("sha256").update(latest.source).update("\0").update(JSON.stringify(latest.assets)).digest("hex")!==sourceHash)
        throw new Error("Source changed during compilation; retry preview");
      await mkdir(resolve(EXPORT_ROOT,"cache"),{recursive:true});
      await atomicJson(resolve(EXPORT_ROOT,"cache",hash+".documents.json"),input.documents);
    }
    await mkdir(dir,{recursive:true});
    report("publishing-static-preview");
    // Static publication is completed before updating the latest pointer.
    const compiledUrl=publishCompiledCache(hash, finalCompiled);
    await atomicJson(resolve(dir,"compiled.json"),finalCompiled);
    await utimes(cached,new Date(),new Date());
    await pruneCache(cacheDir,indexFile,index.entries||[],hash);
    const preview={
      id,revisionId:id,contentHash:hash,sourceHash,path:validatedPath,
      compiledUrl, ...(input.documents.length ? {hasDocuments:true} : {}), ...(edlCompiledUrl ? {edlCompiledUrl} : {}), resourceUri:RESOURCE_URI,
      assetBaseUrl:publicOrigin()+"/files/_neoy/markcut/generated/"+id+"/",
    };
    return preview;
  });
  activeCompilesByPath.set(validatedPath,task);
  pendingCompiles.set(key,task);
  try{return await task;} finally{
    pendingCompiles.delete(key);
    if(activeCompilesByPath.get(validatedPath)===task)activeCompilesByPath.delete(validatedPath);
  }
}

// Compatibility export: there is no longer a managed player to stop.
export function stopManagedVideoPreview() {}

export function buildPreviewHtml() {
  const playerScriptUrl = publishPlayerBundle(bundlePath);
  // Base64 keeps HTML parser-sensitive sequences inside the large JS bundle
  // from terminating the embedding script tag or leaking source into the DOM.
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Markcut</title>
<style>body{font:14px system-ui;margin:0;background:#fff;color:#17202a}main{padding:12px;max-width:960px;margin:auto}h1{font-size:17px}.path{font-size:12px;overflow-wrap:anywhere}.transport{display:flex;align-items:center;gap:10px;padding:12px 0}.transport input{flex:1;min-width:50px}button{cursor:pointer;padding:8px;border-radius:6px;border:1px solid #a8a8a8}#approve{background:#198038;color:white}#changes{background:#c72b29;color:white}#comment-entry{display:flex;align-items:center;gap:6px;margin:5px 0}#feedback{flex:1;min-width:0;box-sizing:border-box;height:34px;padding:6px 9px;border:1px solid #b5bdc8;border-radius:6px}#comment-mode{max-width:102px;height:34px;border:1px solid #b5bdc8;border-radius:6px;background:white}#save-spot,#remove-spot{width:34px;height:34px;padding:0;font-size:19px}#comment-entry button:disabled{opacity:.4;cursor:default}.review-actions{display:flex;justify-content:space-between;align-items:center;width:100%;gap:16px}.review-actions button{min-width:110px}#remotion-canvas{background:#090b12}#status{flex:1;min-width:0;font-size:12px;color:#526071;text-align:center;overflow-wrap:anywhere}#status:empty{display:none}#scene-thumbnails{display:flex;gap:7px;overflow-x:auto;padding:12px 2px;scrollbar-width:thin} .scene-pill{flex-shrink:0;padding:7px 11px;border:1px solid #d4dbe4;border-radius:9px;cursor:pointer;background:#f5f7fa;color:#475569;font-size:12px;white-space:nowrap} .scene-pill.active{background:#e7f0ff;color:#125ea2;border-color:#408bd7} .scene-pill.commented{border-color:#cc8b12;background:#fff4d6;color:#764900;font-weight:650} .scene-pill.commented::after{content:' •';color:#ad5b00} #comment-list{display:grid;gap:4px;margin:8px 0} #comment-list>div{display:flex;gap:8px} #comment-list button:first-child{flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis} #comment-target{font-size:12px;color:#526071;margin:8px 0}</style>
<style>.comment-marker{position:absolute;top:50%;transform:translate(-50%,-50%);width:20px;height:20px;min-width:20px;padding:0;border:0;border-radius:50%;background:transparent;z-index:10;cursor:pointer;touch-action:none}.comment-marker::after{content:'';display:block;width:14px;height:14px;border-radius:50%;margin:auto;background:#f59e0b;border:2px solid white;box-sizing:border-box}.comment-marker.scope-scene::after{background:#3b82f6}.comment-marker.scope-overall{left:-28px!important}.comment-marker.scope-overall::after{background:#8b5cf6}.comment-marker.scope-overall.placeholder::after{background:transparent;border-color:#8b5cf6}.comment-marker.selected::after,.comment-marker:focus-visible::after{outline:2px solid #2563eb;outline-offset:2px}.comment-marker:hover::after{transform:scale(1.2)}</style>
<style>#comment-entry{position:relative;display:block}#feedback{display:block;width:100%;height:auto;min-height:76px;max-height:240px;field-sizing:content;resize:none;padding:9px 112px 32px 9px;font:inherit}#comment-tools{position:absolute;bottom:6px;right:8px;display:flex;align-items:center;gap:2px;background:white}#comment-tools>*{width:30px;height:28px;padding:0;border:0;background:transparent;color:#526071;font:inherit;text-align:center}#comment-tools button{font-size:20px}#comment-tools>*:focus-visible{outline:2px solid #408bd7;outline-offset:-2px}#comment-mode{width:70px;max-width:none;font-size:12px;font-weight:650;text-align:center;text-align-last:center;line-height:28px}#comment-mode:has(option[value=spot]:checked){color:#b45309}#comment-mode:has(option[value=scene]:checked){color:#2563eb}#overall-mode{width:70px;height:28px;line-height:28px;text-align:center;font-size:12px;font-weight:650;color:#7c3aed}</style>
<style>${readFileSync(resolve(moduleDir,'preview-mobile.css'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'')}</style>
<style>body.markcut-design-mode #approve,body.markcut-design-mode #changes,body.markcut-design-mode #questions-submit{display:none!important}
body.markcut-design-mode .review-actions{justify-content:center}body.markcut-design-mode #status{font-weight:500}#design-compile-status{display:none}body.markcut-design-mode #design-compile-status:not(:empty){display:block;padding:8px;font-size:13px;font-weight:600;color:#9a3412;overflow-wrap:anywhere}</style>
</head><body><main><header style="display:flex;justify-content:space-between;align-items:center"><h1>Markcut · <span id="video-md-version">video</span></h1><div style="display:flex;align-items:center;gap:14px;margin-left:auto"><span id="header-tts"></span><span id="markcut-video-selector-slot"></span><span id="player-version" style="font-size:12px;color:#667">${PREVIEW_VERSION}</span></div></header><div id="design-compile-status" role="status"></div><div class="path" id="path-label" hidden></div><div id="interactive-ui" hidden><div id="remotion-root"></div>
<div id="comment-entry"><textarea id="feedback" rows="3" aria-label="Feedback" placeholder="Add a comment…"></textarea><div id="comment-tools"><select id="comment-mode" aria-label="Comment scope" title="Comment scope"><option value="spot" style="color:#b45309">Spot</option><option value="scene" style="color:#2563eb">Scene</option></select><span id="overall-mode" hidden>Overall</span><button id="save-spot" type="button" title="Add or update comment" aria-label="Add or update comment">+</button><button id="remove-spot" type="button" title="Remove selected comment" aria-label="Remove selected comment" disabled>−</button></div></div>
<div class="review-actions"><button id="questions-submit" type="button" hidden>Submit</button><button id="changes">Submit feedback</button><span id="status" role="status">Starting preview…</span><button id="approve">Approve</button></div></div></main>
<script src="${playerScriptUrl}"></script>
<script>${buildPreviewBridgeScript().replaceAll("__MARKCUT_ORIGIN__",JSON.stringify(publicOrigin()))}</script></body></html>`;
}
