// Read-only sampled inspection of the actual Remotion composition.
// Never select a subject, change the authored crop, or infer a tracking path.
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,mkdtempSync,rmSync,copyFileSync,statSync} from 'node:fs';
import {dirname,basename,resolve,join,relative,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseMarkdownDescriptive,compileDescriptiveRoot,resolveMediaDurations,parseImportsBlock,extractDependencySpecs} from '../player/pipeline.mjs';
import {validateAssetsRelative,validateLocalAssetsExist,collectTreeAssets} from '../render/validate-assets.mjs';
import {nativeMapMissingKey,googleMapErrorLine} from '../render/google-map-health.mjs';
import {timelineOccurrences} from './timeline.mjs';
import {spatialSourceFingerprint} from '../vision/source-fingerprint.mjs';

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const MAX_SAMPLES=24;
const round=n=>Math.round(n*10000)/10000;
const inside=(base,p)=>{const r=relative(base,p);return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('../')&&!r.startsWith('..\\')};
function local(base,src){
  if(typeof src!=='string'||!src||isAbsolute(src)||/^[a-z][a-z0-9+.-]*:/i.test(src))return null;
  const p=resolve(base,src);
  if(!inside(base,p)||!existsSync(p)||!inside(realpathSync(base),realpathSync(p))||!statSync(p).isFile())return null;
  return p;
}
export function projectBox(bbox,source,canvas,fit,alignment=[.5,.5]){
  const [sw,sh]=source,[cw,ch]=canvas;
  const s=fit==='cover'?Math.max(cw/sw,ch/sh):Math.min(cw/sw,ch/sh);
  const w=fit==='fill'?cw:sw*s,h=fit==='fill'?ch:sh*s;
  const [x,y,bw,bh]=bbox;
  const left=(cw-w)*alignment[0]+x*w,top=(ch-h)*alignment[1]+y*h;
  const right=left+bw*w,bottom=top+bh*h;
  const area=Math.max(0,Math.min(cw,right)-Math.max(0,left))*Math.max(0,Math.min(ch,bottom)-Math.max(0,top));
  return {outputBbox:[left/cw,top/ch,(right-left)/cw,(bottom-top)/ch].map(round),visibleFraction:round(area/((right-left)*(bottom-top)))};
}
export function pixelStats(bytes,width,height){
  const hist=Array(256).fill(0),rgb=[0,0,0];let edge=0,n=0,lastRow=new Float64Array(width),left=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*3,r=bytes[i],g=bytes[i+1],b=bytes[i+2],l=.2126*r+.7152*g+.0722*b;
    rgb[0]+=r;rgb[1]+=g;rgb[2]+=b;hist[Math.round(l)]++;
    if(x){edge+=Math.abs(l-left);n++} if(y){edge+=Math.abs(l-lastRow[x]);n++}
    lastRow[x]=l;left=l;
  }
  const count=width*height,q=p=>{let sum=0;for(let i=0;i<256;i++){sum+=hist[i];if(sum>=count*p)return i}return 255};
  return {rgbMean:rgb.map(v=>round(v/count)),lumaMean:round(hist.reduce((a,v,i)=>a+v*i,0)/count),lumaP05:q(.05),lumaP50:q(.5),lumaP95:q(.95),contrastRange:q(.95)-q(.05),darkFraction:round(hist.slice(0,6).reduce((a,v)=>a+v,0)/count),brightFraction:round(hist.slice(250).reduce((a,v)=>a+v,0)/count),edgeGradient:round(edge/Math.max(1,n)),lumaHistogram:hist};
}
function stats(file){
  const w=160,h=160,b=execFileSync('ffmpeg',['-v','error','-nostdin','-i',file,'-vf',`scale=${w}:${h}`,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'],{timeout:30000,maxBuffer:w*h*3+1024});
  if(b.length!==w*h*3)throw Error('Unexpected picture sample byte length');
  return pixelStats(b,w,h);
}
function dimensions(file){
  const p=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_streams','-of','json',file],{encoding:'utf8',timeout:10000,maxBuffer:1024*1024}));
  const v=p.streams[0],rotation=Number(v?.side_data_list?.find(x=>typeof x.rotation==='number')?.rotation??0);
  if(!v?.width||!v.height)throw Error('Missing display dimensions');
  // Non-square pixels / uncommon rotations need manual visual inspection.
  if(v.sample_aspect_ratio&&!['1:1','N/A','0:1'].includes(v.sample_aspect_ratio)||Math.abs(rotation)%90!==0)return null;
  return Math.abs(rotation)%180===90?[v.height,v.width]:[v.width,v.height];
}
function loadEvidence(base,src){
  const media=local(base,src);
  if(!media)return null;
  const metaPath=local(base,relative(base,join(dirname(media),'metadata.json')));
  if(!metaPath)return null;
  const m=JSON.parse(readFileSync(metaPath,'utf8'))[basename(media)];
  const samples=m?.perception?.spatial?.samples;
  if(!Array.isArray(samples)||m?.perception?.spatial?.coordinateSpace!=='display-oriented normalized xywh')return null;
  if(!m.perception.spatial.sourceFingerprint?.startsWith("sha256:")||m.perception.spatial.sourceFingerprint!==spatialSourceFingerprint(media))return null;
  return {samples,size:dimensions(media)};
}
function validBox(b){
  return Array.isArray(b)&&b.length===4&&b.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)&&b[2]>0&&b[3]>0&&b[0]+b[2]<=1.000001&&b[1]+b[3]<=1.000001;
}
function frameEvidence(base,clip,frame,fps,canvas,active,evidence){
  const sourceSeconds=clip.sourceStart+(frame-clip.startFrame)*clip.rate/fps;
  const result={...clip,sourceSeconds:round(sourceSeconds),subjectGeometry:'unverified',subjects:[]};
  if(!['image','video'].includes(clip.kind))return result;
  try{
    if(!evidence.has(clip.src))evidence.set(clip.src,loadEvidence(base,clip.src));
    const e=evidence.get(clip.src);
    if(!e?.size)return {...result,reason:'source spatial metadata or display dimensions unavailable'};
    const sample=e.samples.filter(s=>s.status==='observed'||s.status==='partial').sort((a,b)=>Math.abs(a.sourceSeconds-sourceSeconds)-Math.abs(b.sourceSeconds-sourceSeconds))[0];
    if(!sample||Math.abs(sample.sourceSeconds-sourceSeconds)>Math.max(.1,1/fps))return {...result,reason:'no close source-time observation'};
    const subjects=(sample.subjects??[]).filter(s=>validBox(s.bbox));
    result.observedSourceSeconds=sample.sourceSeconds;
    result.subjects=subjects;
    if(clip.geometry!=='simple'||active.length!==1)return {...result,reason:'complex composition/overlay; inspect rendered frame manually'};
    result.subjectGeometry='estimated-from-sampled-source-box';
    result.subjects=subjects.map(s=>({...s,...projectBox(s.bbox,e.size,canvas,clip.fit,clip.objectPosition)}));
    return result;
  }catch(e){return {...result,reason:'invalid source spatial metadata or probe failed'};}
}
export function chooseFrames(at,fps,total,clips,sourceSamples=()=>[]){
  if(at!==undefined){
    const tokens=at.split(',');
    if(tokens.length>MAX_SAMPLES||tokens.some(s=>!s.trim()||!Number.isFinite(Number(s))||Number(s)<0||Number(s)*fps>=total))throw Error('Provide 1–24 valid presentation seconds within the composition');
    return [...new Set(tokens.map(s=>Math.min(total-1,Math.round(Number(s)*fps))))].sort((a,b)=>a-b);
  }
  const candidates=[0,total-1,...clips.map(c=>{
    const midpoint=Math.floor((c.startFrame+c.endFrame-1)/2);
    if(c.kind!=='video'||!c.rate)return midpoint;
    const available=sourceSamples(c).filter(s=>['observed','partial'].includes(s.status)&&s.subjects?.length)
      .map(s=>Math.round(c.startFrame+(s.sourceSeconds-c.sourceStart)*fps/c.rate))
      .filter(f=>f>=c.startFrame&&f<c.endFrame);
    return available.sort((a,b)=>Math.abs(a-midpoint)-Math.abs(b-midpoint))[0]??midpoint;
  })];
  const frames=[...new Set(candidates.filter(f=>f>=0&&f<total))].sort((a,b)=>a-b);
  return frames.length<=MAX_SAMPLES?frames:Array.from({length:MAX_SAMPLES},(_,i)=>frames[Math.round(i*(frames.length-1)/(MAX_SAMPLES-1))]);
}
export async function inspectPicture(file,output,at,progress=()=>{}){
  const base=dirname(file),raw=readFileSync(file,'utf8'),dir=output??join(base,'.markcut','inspect','picture');
  const d=parseMarkdownDescriptive(raw);
  function prepared(n){
    if(n.script||n.type==='include'||(['image','video','audio'].includes(n.type)&&!n.src))throw Error('Picture inspection requires prepared local media; resolve scripts/includes/generated media first');
    for(const c of n.children??[])prepared(c);
  }
  prepared(d);
  const errors=[...validateAssetsRelative(d,base),...validateLocalAssetsExist(d,base)];
  for(const a of collectTreeAssets(d))if(!local(base,a.value)&&!(a.subtitle&&!/\.vtt$/i.test(a.value)))errors.push('Picture inspection requires confined local assets: '+a.path);
  if(errors.length)throw Error(errors.join('; '));
  const timed=await resolveMediaDurations(d,{baseDir:base});
  const root=compileDescriptiveRoot(timed,{googleMapsApiKey:process.env.GOOGLE_MAPS_API_KEY});
  if(nativeMapMissingKey(root,process.env.GOOGLE_MAPS_API_KEY))throw Error('Google Maps key missing for picture inspection');
  const {fps,total,clips}=timelineOccurrences(root,[],'picture');
  const evidence=new Map();
  function sourceSamples(c){
    try{
      if(!evidence.has(c.src))evidence.set(c.src,loadEvidence(base,c.src));
      return evidence.get(c.src)?.samples??[];
    }catch{return [];}
  }
  const frames=chooseFrames(at,fps,total,clips,sourceSamples);
  const revision=createHash('sha256').update(raw).digest('hex');
  const outDir=join(dir,`revision-${revision.slice(0,12)}-${Date.now()}`);
  mkdirSync(outDir,{recursive:true,mode:0o700});
  const tmp=mkdtempSync(join(tmpdir(),'markcut-picture-'));
  const report={version:1,document:basename(file),revision,fps,durationSeconds:total/fps,canvas:[root.width,root.height],
    analysis:{method:'actual sampled Remotion stills; decoded 160x160 RGB statistics, not perceptual grade or full-film playback',subjectGeometry:'approximate projection for single simple native media using sampled source evidence; no tracking or occlusion inference',coverage:'sampled only; use --at for disputed moments'},frames:[]};
  let browser;
  try{
    // Same custom-component bundler as render; no source Markdown rewrite.
    const fence=raw.match(/^(```|~~~)\s*js imports\s*\n([\s\S]*?)^\1\s*$/m);
    const imports=fence?.[2]??root.importsBlock;
    if(!root.imports&&imports?.trim()){
      const {bundleFromEntries}=await import('../player/bundler.mjs');
      const bundleDir=join(tmp,'components');mkdirSync(bundleDir,{recursive:true});
      const b=await bundleFromEntries(parseImportsBlock(imports),extractDependencySpecs(imports),imports,bundleDir);
      if(b.url){
        const name=basename(b.url),src=join(bundleDir,name),rel=join('.markcut','generated','components',name);
        mkdirSync(dirname(join(base,rel)),{recursive:true});copyFileSync(src,join(base,rel));root.imports=rel;
      }
    }
    const {bundle}=await import('@remotion/bundler');
    const {selectComposition,renderStill,openBrowser}=await import('@remotion/renderer');
    progress('inspect','Preparing actual Remotion picture frames');
    const serveUrl=await bundle({entryPoint:join(ROOT,'src','index.ts'),rootDir:ROOT,publicDir:base,symlinkPublicDir:true,outDir:join(tmp,'bundle')});
    const inputProps={root};
    let failure='';
    const onBrowserLog=log=>{const msg=String(log.text??'');if(googleMapErrorLine(msg)||/Failed to load component registry/i.test(msg))failure=msg.slice(0,400)};
    browser=await openBrowser('chrome',{chromiumOptions:{gl:'angle'},logLevel:'error'});
    const composition=await selectComposition({serveUrl,id:'Root',inputProps,onBrowserLog,puppeteerInstance:browser,logLevel:'error'});
    if(composition.durationInFrames!==total||composition.fps!==fps)throw Error('Picture timeline disagrees with actual Remotion composition');
    for(const frame of frames){
      const name=`frame-${String(frame).padStart(6,'0')}.png`,path=join(outDir,name);
      await renderStill({serveUrl,composition,inputProps,frame,output:path,imageFormat:'png',onBrowserLog,puppeteerInstance:browser,logLevel:'error'});
      if(failure)throw Error('Picture render reported provider/component failure: '+failure);
      const active=clips.filter(c=>frame>=c.startFrame&&frame<c.endFrame);
      report.frames.push({frame,seconds:round(frame/fps),file:name,pixels:stats(path),active:active.map(c=>frameEvidence(base,c,frame,fps,[root.width,root.height],active,evidence))});
      if(report.frames.length===frames.length)progress('inspect','Picture sampling completed',{completed:frames.length,total:frames.length});
    }
    const reportPath=join(outDir,'picture.json');writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{mode:0o600});
    return {status:'complete',report:reportPath,revision,samples:report.frames.length,subjectGeometry:report.frames.flatMap(f=>f.active).filter(c=>c.subjectGeometry==='estimated-from-sampled-source-box').length};
  }finally{try{if(browser)await browser.close({silent:true});}finally{rmSync(tmp,{recursive:true,force:true});}}
}
