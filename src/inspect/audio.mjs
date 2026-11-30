// Read-only inspection of prepared, local media. No AI generation or remote fetch.
import {readFileSync,writeFileSync,mkdirSync,existsSync,statSync,renameSync,realpathSync} from 'node:fs';
import {resolve,dirname,join,basename,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseMarkdownDescriptive,compileDescriptiveRoot,getDurationInSeconds,mediaTiming,resolveMediaDurations,gainAt} from '../player/pipeline.mjs';
const RATE=16000, CHANNELS=2, STEP=.25, MAX_SECONDS=1800;
const hash=s=>createHash('sha256').update(s).digest('hex');
const round=n=>Math.round(n*1e6)/1e6;
const db=v=>round(20*Math.log10(Math.max(1e-6,v)));
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function local(base,src) {
  if(typeof src!=='string'||!src||isAbsolute(src)||/^[a-z][a-z0-9+.-]*:/i.test(src))return null;
  const p=resolve(base,src), rel=relative(base,p);
  if(rel==='..'||rel.startsWith('../')||!existsSync(p)||!statSync(p).isFile())return null;
  const actual=realpathSync(p), realRel=relative(realpathSync(base),actual);
  return realRel==='..'||realRel.startsWith('../')?null:actual;
}
function loadSource(path,cache) {
  const st=statSync(path), key=hash(JSON.stringify([path,st.size,st.mtimeMs,st.ctimeMs,RATE,CHANNELS,1]));
  const manifest=join(cache,key+'.json'), pcm=join(cache,key+'.f32');
  if(existsSync(manifest)){
    const meta=JSON.parse(readFileSync(manifest,'utf8'));
    if(!meta.hasAudio)return {...meta,samples:new Float32Array(),cached:true};
    if(existsSync(pcm)&&statSync(pcm).size===meta.bytes){
      const bytes=readFileSync(pcm);return {...meta,samples:new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4),cached:true};
    }
  }
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',path],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024}));
  const tracks=probe.streams.filter(s=>s.codec_type==='audio');
  if(!tracks.length){const meta={hasAudio:false,bytes:0};writeFileSync(manifest,JSON.stringify(meta));return {...meta,samples:new Float32Array(),cached:false};}
  const seconds=Number(probe.format?.duration);
  if(!Number.isFinite(seconds)||seconds>MAX_SECONDS)throw Error('source duration unknown or exceeds 30-minute inspection limit');
  const bytes=execFileSync('ffmpeg',['-v','error','-nostdin','-i',path,'-map','0:a:0','-vn','-ac',String(CHANNELS),'-ar',String(RATE),'-f','f32le','-'],{timeout:120000,maxBuffer:(MAX_SECONDS+1)*RATE*CHANNELS*4});
  const meta={hasAudio:true,bytes:bytes.length,durationSeconds:bytes.length/(4*RATE*CHANNELS),audioStreams:tracks.length,sampleRate:RATE,channels:CHANNELS};
  const temp=pcm+'.'+process.pid;writeFileSync(temp,bytes);renameSync(temp,pcm);
  const tmpManifest=manifest+'.'+process.pid;writeFileSync(tmpManifest,JSON.stringify(meta));renameSync(tmpManifest,manifest);
  return {...meta,samples:new Float32Array(bytes.buffer,bytes.byteOffset,bytes.length/4),cached:false};
}
function vttCues(path) {
  if(!path)return [];
  const parse=s=>s.split(':').reduce((a,b)=>a*60+Number(b.replace(',','.')),0);
  return readFileSync(path,'utf8').replace(/\r/g,'').split(/\n\s*\n/).flatMap(block=>{
    const lines=block.split('\n'), i=lines.findIndex(s=>s.includes('-->'));
    if(i<0)return [];
    const m=lines[i].match(/(\d+(?::\d+)+[.,]\d+)\s+-->\s+(\d+(?::\d+)+[.,]\d+)/);
    if(!m)return [];
    const start=parse(m[1]),end=parse(m[2]);
    return Number.isFinite(start)&&end>start?[{start,end,text:lines.slice(i+1).join('\n')}]:[];
  });
}
function sourceCues(base,src) {
  const media=local(base,src);
  if(!media)return [];
  const dir=dirname(media), metadata=join(dir,'metadata.json');
  if(!existsSync(metadata))return [];
  try{
    const entry=JSON.parse(readFileSync(metadata,'utf8'))[basename(media)];
    return vttCues(local(dir,entry?.perception?.subtitle));
  }catch{return [];}
}
/** Mirrors FolderLeaf's frame durations, series overlap, and background repeats. */
export function audioOccurrences(root,diagnostics=[]) {
  getDurationInSeconds(root);
  const fps=root.fps||30, frames=n=>Math.max(1,Math.floor((n.durationInSeconds??0)*fps));
  if(!Number.isFinite(fps)||fps<=0)throw Error('invalid composition fps');
  const total=Math.max(1,Math.ceil((root.durationInSeconds??0)*fps)),clips=[];
  if(!Number.isFinite(total)||total/fps>MAX_SECONDS)throw Error('inspection exceeds 30-minute composition limit');
  function walk(n,from,limit,scene,path,background=false,muted=false){
    if(n.visible===false||from>=limit)return;
    if(n.type==='scene')scene=n.name||n.id;
    if(n.type==='audio'||n.type==='video'){
      const start=n.start??0,end=n.end??(start+(n.duration??1));
      const activeFrom=from+Math.floor(start*fps), activeEnd=Math.min(limit,activeFrom+Math.max(1,Math.floor((end-start)*fps)));
      if(activeEnd<=activeFrom)return;
      const timing=mediaTiming(n,fps,n.type);
      const sourceStart=timing.startFrom/fps,rate=timing.playbackRate;
      const sourceEnd=sourceStart+(timing.endAt-timing.startFrom)*rate/fps;
      if(clips.length>=10000)throw Error("inspection exceeds 10000 audio occurrences");
      clips.push({id:n.id??null,path,scene,kind:n.type,src:n.src??null,background,mutedByAncestor:muted,
        startFrame:activeFrom,endFrame:activeEnd,sourceStart,sourceEnd,rate,
        volume:n.volume??1,gain:n.gain??1,foreground:n.foreground??false});
      return;
    }
    if(['component','include','rhythm','map'].includes(n.type)){
      diagnostics.push({id:n.id,scene,reason:`${n.type} may contain opaque audio; not inspected`});
      return;
    }
    const children=(n.children??[]).filter(c=>c.visible!==false);
    const normal=children.filter(c=>!c.isBackground);
    const transition=n.isSeries&&n.transition&&!normal.every(c=>c.type==='audio')?Math.floor((n.transitionTime??.5)*fps):0;
    if(n.isSeries&&n.transition&&normal.every(c=>c.type==='audio'))diagnostics.push({id:n.id,reason:'legacy all-audio transition duration differs from playback; report clipped to actual root duration'});
    for(const [i,c] of children.entries()){
      if(!c.isBackground)continue;
      const d=frames(c);
      for(let p=from;p<limit;p+=d)walk(c,p,Math.min(limit,p+d),scene,path+'.'+i, true,muted);
    }
    let cursor=from;
    for(const c of normal){
      const d=frames(c), pos=n.isSeries?cursor:from;
      walk(c,pos,n.isSeries?Math.min(limit,pos+d):limit,scene,path+'.'+children.indexOf(c),background,muted);
      if(n.isSeries)cursor+=d-transition;
    }
  }
  walk(root,0,total,null,'root');
  return {fps,total,clips};
}
function bins(samples,rate=RATE) {
  const size=Math.round(STEP*rate)*CHANNELS,out=[];
  for(let i=0;i<samples.length;i+=size){
    let sum=0,peak=0,count=0;
    for(let j=i;j<Math.min(samples.length,i+size);j++){const a=samples[j];sum+=a*a;peak=Math.max(peak,Math.abs(a));count++;}
    out.push({t:round(i/(rate*CHANNELS)),rmsDb:db(Math.sqrt(sum/count)),peakDb:db(peak)});
  }
  return out;
}
function quietRanges(signal,duration,threshold=-50){
  const out=[];
  for(const p of signal){
    if(p.rmsDb>=threshold)continue;
    const end=Math.min(duration,p.t+STEP),last=out.at(-1);
    if(last&&Math.abs(last[1]-p.t)<1e-6)last[1]=round(end);
    else out.push([p.t,round(end)]);
  }
  return out;
}
function makeSvg(report) {
  const w=1260,left=245,right=20,width=w-left-right,duration=report.durationSeconds;
  const x=t=>left+t/duration*width;
  const rows=report.clips.length+2,h=60+rows*64;
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/><g font-family="Arial,sans-serif" fill="#152a39"><text x="14" y="24" font-size="16">Audio inspection · ${esc(report.document)} · ${duration.toFixed(2)}s</text><text x="14" y="42" font-size="11">Gray = source RMS; green = applied gain; blue = estimated combined signal. ${report.diagnostics.length} diagnostics.</text>`;
  for(let t=0;t<=duration;t+=Math.max(1,Math.ceil(duration/10))){
    svg+=`<line x1="${x(t)}" x2="${x(t)}" y1="55" y2="${h-8}" stroke="#e3e7ea"/><text x="${x(t)}" y="54" font-size="10">${t}s</text>`;
  }
  function wave(points,start,y,color){return points.map(p=>{const a=Math.max(0,Math.min(24,(p.rmsDb+65)*24/65));const xx=x(start+p.t);return `<line x1="${xx}" x2="${xx}" y1="${y-a}" y2="${y+a}" stroke="${color}" stroke-width="2"/>`;}).join('');}
  report.clips.forEach((c,i)=>{
    const y=85+i*64;
    svg+=`<text x="12" y="${y-5}" font-size="11">${esc(((c.scene||'root')+' / '+(c.id||c.path)).slice(0,45))}</text><text x="12" y="${y+10}" font-size="10" fill="#526373">${esc(basename(c.src||'(unresolved)'))} · ${c.timelineRange[0].toFixed(2)}–${c.timelineRange[1].toFixed(2)}s</text><rect x="${x(c.timelineRange[0])}" y="${y-26}" width="${Math.max(1,x(c.timelineRange[1])-x(c.timelineRange[0]))}" height="52" rx="3" fill="#eaf0f1"/>${wave(c.sourceSignal??[],c.timelineRange[0],y,'#9ca6ad')}${wave(c.effectiveSignal??[],c.timelineRange[0],y,'#22835e')}`;
    for(const cue of c.sourceCues??[])svg+=`<rect x="${x(cue.timelineRange[0])}" y="${y+20}" width="${Math.max(1,x(cue.timelineRange[1])-x(cue.timelineRange[0]))}" height="5" fill="#d2a14c"><title>${esc(cue.text)}</title></rect>`;
  });
  let y=85+report.clips.length*64;
  svg+=`<text x="12" y="${y}" font-size="12">Caption cues</text>`;
  for(const c of report.captions)svg+=`<rect x="${x(c.start)}" y="${y-11}" width="${Math.max(1,x(c.end)-x(c.start))}" height="22" rx="3" fill="#d2a14c"><title>${esc(c.text)}</title></rect>`;
  y+=64;svg+=`<text x="12" y="${y}" font-size="12">Estimated mix</text>${wave(report.estimatedMix.signal,0,y,'#3278a3')}</g></svg>`;
  return svg;
}
export async function inspectAudio(file,output) {
  if(!file.endsWith('.md'))throw Error('audio inspection currently accepts Markdown only');
  const base=dirname(file), dir=output??join(base,'.markcut','inspect','audio');
  const cache=join(base,'.markcut','inspect','pcm-v1');mkdirSync(dir,{recursive:true});mkdirSync(cache,{recursive:true});
  const diagnostics=[],descriptive=parseMarkdownDescriptive(readFileSync(file,'utf8'));
  function prepared(n){
    if(n.script||((n.type==='video'||n.type==='audio')&&!n.src))diagnostics.push({id:n.id,reason:'unresolved generated media or script; inspect prepared Markdown only'});
    for(const c of n.children??[])prepared(c);
  }
  prepared(descriptive);
  // Probe only accessible local prepared assets; never invoke generation or fetch a URL.
  // Use argv rather than shell interpolation for arbitrary media filenames.
  function fillDurations(n){
    if(!(n.type==='video'&&n.playbackRate!==undefined)&&['video','audio'].includes(n.type)&&!(n.duration>0)&&n.endAt==null&&!(n.isBackground&&n.duration==null)){
      const p=local(base,n.src);
      if(p){
        try{
          const duration=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',p],{encoding:'utf8',timeout:10000}).trim());
          if(!(duration>0)||!Number.isFinite(duration))throw Error('unknown media duration');
          n.duration=duration;n.startFrom??=0;n.endAt??=duration;
        }catch(e){diagnostics.push({id:n.id??null,src:n.src,reason:'duration probe failed: '+e.message});}
      }else diagnostics.push({id:n.id??null,src:n.src,reason:'duration not resolved; compiler default may differ from a fully resolved render'});
    }
    for(const c of n.children??[])fillDurations(c);
  }
  fillDurations(descriptive);
  const timed=await resolveMediaDurations(descriptive,{baseDir:base,explicitOnly:true,skip:/^[a-z][a-z0-9+.-]*:|^\/|(?:^|\/)\.\.(?:\/|$)/i});
  const root=compileDescriptiveRoot(timed),{fps,total,clips}=audioOccurrences(root,diagnostics);
  const seconds=total/fps;
  if(seconds>MAX_SECONDS||clips.length>10000)throw Error('inspection exceeds 30-minute or 10000 occurrence limit');
  const mix=new Float32Array(Math.ceil(seconds*RATE)*CHANNELS), sources=new Map();
  const report={version:1,document:basename(file),fps,durationSeconds:seconds,analysis:{sampleRate:RATE,channels:CHANNELS,bucketSeconds:STEP,method:'decoded local PCM; linear frame gain and source-time sampling; combined signal estimate, not rendered playback',gainRange:[0,4]},diagnostics,clips:[],captions:[],estimatedMix:null};
  for(const clip of clips){
    const {startFrame,endFrame,sourceStart,rate,volume,gain,src}=clip, t0=startFrame/fps,t1=endFrame/fps;
    const item={...clip,timelineRange:[round(t0),round(t1)],sourceRange:[round(sourceStart),round(sourceStart+(t1-t0)*rate)],hasAudio:null,sourceSignal:[],effectiveSignal:[],sourceCues:[]};
    report.clips.push(item);
    const p=local(base,src);
    if(!p){diagnostics.push({id:clip.id,reason:'source unavailable/nonlocal; audio not inspected'});continue;}
    try{
      if(!sources.has(p))sources.set(p,loadSource(p,cache));
      const source=sources.get(p);item.hasAudio=source.hasAudio;item.cacheHit=source.cached;
      if(!source.hasAudio)continue;
      if(source.audioStreams>1&&!diagnostics.some(d=>d.src===src&&d.reason==='multiple audio streams; first decoded'))diagnostics.push({id:clip.id,src,reason:'multiple audio streams; first decoded'});
      if(rate!==1)diagnostics.push({id:clip.id,reason:'non-unit rate signal estimated by source sampling; pitch-preserving rendering may differ'});
      const offset=Math.round(t0*RATE),n=Math.max(0,Math.min(mix.length/CHANNELS-offset,Math.round(t1*RATE)-offset));
      const raw=new Float32Array(n*CHANNELS),effective=new Float32Array(n*CHANNELS);
      for(let i=0;i<n;i++){
        const sourceIndex=Math.floor((sourceStart+i/RATE*rate)*RATE)*CHANNELS;
        const mul=clip.mutedByAncestor?0:volume*gainAt(gain,Math.floor(i/RATE*fps)/fps);
        for(let ch=0;ch<CHANNELS;ch++){
          const value=source.samples[sourceIndex+ch]??0, j=i*CHANNELS+ch;
          raw[j]=value;effective[j]=value*mul;mix[offset*CHANNELS+j]+=effective[j];
        }
      }
      item.sourceSignal=bins(raw);item.effectiveSignal=bins(effective);
      item.quietSourceRanges=quietRanges(item.sourceSignal,t1-t0);item.quietEffectiveRanges=quietRanges(item.effectiveSignal,t1-t0);
      item.sourceCues=sourceCues(base,src).flatMap(c=>{
        const a=Math.max(c.start,sourceStart),b=Math.min(c.end,sourceStart+(t1-t0)*rate);
        return b>a?[{text:c.text,sourceRange:[a,b],timelineRange:[round(t0+(a-sourceStart)/rate),round(t0+(b-sourceStart)/rate)]}]:[];
      });
      if(item.sourceRange[1]>source.durationSeconds+1/fps)diagnostics.push({id:clip.id,reason:'selected source exceeds decoded audio extent; trailing source signal is zero'});
    }catch(e){diagnostics.push({id:clip.id,reason:String(e.message)});}
  }
  const subtitle=local(base,root.subtitle?.src);
  if(root.subtitle?.src&&!subtitle)diagnostics.push({reason:'root subtitle unavailable/nonlocal'});
  report.captions=vttCues(subtitle).flatMap(c=>c.start<seconds?[{...c,end:Math.min(c.end,seconds)}]:[]);
  let peak=0,clipped=0;for(const v of mix){peak=Math.max(peak,Math.abs(v));if(Math.abs(v)>1)clipped++;}
  const signal=bins(mix);
  report.estimatedMix={signal,quietRanges:quietRanges(signal,seconds),quietThresholdDb:-50,peakDb:db(peak),samplesAboveFullScale:clipped};
  // Report cache paths only, never change video.md or generated subtitle/media assets.
  const json=join(dir,'audio-report.json'),svg=join(dir,'audio-timeline.svg');
  writeFileSync(json,JSON.stringify(report,null,2)+'\n');writeFileSync(svg,makeSvg(report));
  return {report:json,timeline:svg,durationSeconds:seconds,clips:clips.length,diagnostics:diagnostics.length,estimatedPeakDb:report.estimatedMix.peakDb,samplesAboveFullScale:clipped};
}
