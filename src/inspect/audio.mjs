// Read-only inspection of prepared, local media. No AI generation or remote fetch.
import {readFileSync,writeFileSync,mkdirSync,existsSync,statSync,renameSync,realpathSync} from 'node:fs';
import {resolve,dirname,join,basename,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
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
        volume:n.volume??1,gain:n.gain??1,foreground:n.foreground??false,isNarration:n.isNarration===true});
      return;
    }
    if(n.type==='rhythm'){
      const pos=from+Math.round((n.start??0)*fps),stop=Math.min(limit,pos+Math.round(((n.end??n.durationInSeconds??0)-(n.start??0))*fps));
      if(n.src&&n.volume!==0)diagnostics.push({id:n.id,scene,reason:'rhythm-owned looping audio is opaque; prefer independent root music bed'});
      for(const [i,c] of (n.children??[]).entries()){
        const a=pos+Math.round((c.start??0)*fps),b=Math.min(stop,pos+Math.round((c.end??0)*fps));
        if(b>a)walk({...c,start:0,end:(b-a+1e-7)/fps,durationInSeconds:(b-a+1e-7)/fps,isBackground:false},a,b,scene,path+'.'+i,background,muted);
      }
      return;
    }
    if(['component','include','map'].includes(n.type)){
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
// Sample a centered 1024-sample Hann-window FFT in each 250ms bucket.
const FFT_SIZE=1024, BAND_EDGES=[0,125,500,1000,2000,4000,8000];
const BAND_NAMES=BAND_EDGES.slice(0,-1).map((lo,i)=>lo+'-'+BAND_EDGES[i+1]+'Hz');
const hann=Float64Array.from({length:FFT_SIZE},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(FFT_SIZE-1)));
const hannEnergy=hann.reduce((sum,v)=>sum+v*v,0);
function bandPowers(samples,first,last){
  const power=new Float64Array(BAND_NAMES.length);
  const count=Math.min(FFT_SIZE,Math.floor((last-first)/CHANNELS));
  const offset=first+Math.floor((last-first-count*CHANNELS)/(2*CHANNELS))*CHANNELS;
  for(let ch=0;ch<CHANNELS;ch++){
    const real=new Float64Array(FFT_SIZE),imag=new Float64Array(FFT_SIZE);
    for(let i=0,j=0;i<FFT_SIZE;i++){
      real[j]=(i<count?samples[offset+i*CHANNELS+ch]:0)*hann[i];
      for(let bit=FFT_SIZE>>1;bit;bit>>=1){j^=bit;if(j&bit)break;}
    }
    for(let len=2;len<=FFT_SIZE;len*=2){
      const step=-2*Math.PI/len;
      for(let k=0;k<len/2;k++){
        const c=Math.cos(step*k),si=Math.sin(step*k);
        for(let i=k;i<FFT_SIZE;i+=len){
          const j=i+len/2,r=c*real[j]-si*imag[j],im=si*real[j]+c*imag[j];
          real[j]=real[i]-r;imag[j]=imag[i]-im;real[i]+=r;imag[i]+=im;
        }
      }
    }
    for(let k=0,b=0;k<=FFT_SIZE/2;k++){
      const hz=k*RATE/FFT_SIZE;
      while(b<BAND_NAMES.length-1&&hz>=BAND_EDGES[b+1])b++;
      power[b]+=(real[k]**2+imag[k]**2)*(k===0||k===FFT_SIZE/2?1:2)/(FFT_SIZE*hannEnergy*CHANNELS);
    }
  }
  return Array.from(power);
}
const powerDb=p=>db(Math.sqrt(p));
const fromDb=d=>10**(d/10);
function bins(samples,rate=RATE) {
  const size=Math.round(STEP*rate)*CHANNELS,out=[];
  for(let i=0;i<samples.length;i+=size){
    let sum=0,peak=0,count=0;
    const end=Math.min(samples.length,i+size);
    for(let j=i;j<end;j++){const a=samples[j];sum+=a*a;peak=Math.max(peak,Math.abs(a));count++;}
    const bands=bandPowers(samples,i,end);
    out.push({t:round(i/(rate*CHANNELS)),rmsDb:db(Math.sqrt(sum/count)),peakDb:db(peak),
      bandDb:Object.fromEntries(BAND_NAMES.map((name,j)=>[name,powerDb(bands[j])]))});
  }
  return out;
}
function weightedPower(signal,start,end,key,offset=0,step=STEP){
  let power=0,weight=0;
  const first=Math.max(0,Math.floor((start-offset)/step)-1);
  for(let i=first;i<signal.length;i++){
    const p=signal[i];if(offset+p.t>=end)break;
    const a=Math.max(start,offset+p.t),b=Math.min(end,offset+p.t+step);
    if(b<=a)continue;
    const val=p[key]??p.bandDb?.[key];
    if(Number.isFinite(val)){power+=fromDb(val)*(b-a);weight+=b-a;}
  }
  return weight?power/weight:0;
}
function loudness(samples,signal){
  const duration=samples.length/(RATE*CHANNELS), rmsDb=powerDb(weightedPower(signal,0,duration,'rmsDb'));
  const bands=Object.fromEntries(BAND_NAMES.map(k=>[k,powerDb(weightedPower(signal,0,duration,k))]));
  if(duration<.4||rmsDb<=-70)return {rmsDb,integratedLufs:null,loudnessRangeLu:null,bandDb:bands};
  const input=Buffer.from(samples.buffer,samples.byteOffset,samples.byteLength);
  const result=spawnSync('ffmpeg',['-hide_banner','-nostdin','-f','f32le','-ar',String(RATE),'-ac',String(CHANNELS),'-i','pipe:0','-af','ebur128=framelog=verbose','-f','null','-'],{input,encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
  if(result.status!==0)throw Error('EBU R128 loudness analysis failed: '+(result.error?.message||result.stderr?.slice(-300)||result.status));
  const summary=result.stderr.split('Summary:').at(-1);
  const i=Number(summary.match(/I:\s*(-?[\d.]+) LUFS/)?.[1]),lra=Number(summary.match(/LRA:\s*(-?[\d.]+) LU/)?.[1]);
  return {rmsDb,integratedLufs:Number.isFinite(i)&&i>-70?i:null,loudnessRangeLu:duration>=3&&Number.isFinite(lra)&&i>-70?lra:null,bandDb:bands};
}
// Compare active background streams to cue-linked source audio or declared narration.
// This is a spectral competition proxy, not isolated speech or perceptual masking.
export function compareTracks(clips,duration){
  const backgrounds=clips.filter(c=>c.background&&c.hasAudio&&c.effectiveSignal.length);
  const others=clips.filter(c=>!c.background&&c.hasAudio&&c.effectiveSignal.length);
  const cues=others.flatMap(c=>c.isNarration?[{timelineRange:c.timelineRange}]:c.sourceCues??[]);
  const out=[];
  for(let start=0;start<duration;start+=STEP){
    const end=Math.min(duration,start+STEP),active=c=>c.timelineRange[0]<end&&c.timelineRange[1]>start;
    const bg=backgrounds.filter(active),fg=others.filter(active);
    if(!bg.length)continue;
    const speech=fg.filter(c=>c.isNarration||(c.sourceCues??[]).some(q=>q.timelineRange[0]<end&&q.timelineRange[1]>start));
    const activeSpeech=cues.some(q=>q.timelineRange[0]<end&&q.timelineRange[1]>start);
    const p=(tracks,k)=>tracks.reduce((sum,c)=>{
      const a=Math.max(start,c.timelineRange[0]),b=Math.min(end,c.timelineRange[1]);
      return sum+weightedPower(c.effectiveSignal,a,b,k,c.timelineRange[0])*(b-a)/(end-start);
    },0);
    const bgPower=p(bg,'rmsDb'),fgPower=p(fg,'rmsDb'),speechPower=p(speech,'rmsDb');
    const bgBand=p(bg,'1000-2000Hz')+p(bg,'2000-4000Hz'),speechBand=p(speech,'1000-2000Hz')+p(speech,'2000-4000Hz');
    const difference=(a,b)=>a>1e-12&&b>1e-12?round(10*Math.log10(a/b)):null;
    out.push({start:round(start),end:round(end),speechCueActive:activeSpeech,backgroundRmsDb:powerDb(bgPower),
      otherRmsDb:powerDb(fgPower),speechProxyRmsDb:speech.length?powerDb(speechPower):null,
      backgroundMinusOtherDb:difference(bgPower,fgPower),backgroundMinusSpeechDb:difference(bgPower,speechPower),
      backgroundMinusSpeech1to4kHzDb:difference(bgBand,speechBand)});
  }
  return out;
}
// Continuous detector: stereo RMS and approximate 180–4000 Hz energy, no captions.
const ACTIVITY_STEP=.05;
function activityBins(samples){
  const size=Math.round(RATE*ACTIVITY_STEP)*CHANNELS,out=[];
  const hp=1-Math.exp(-2*Math.PI*180/RATE),lp=1-Math.exp(-2*Math.PI*4000/RATE);
  const low=[0,0],band=[0,0];
  for(let i=0;i<samples.length;i+=size){
    const end=Math.min(samples.length,i+size);let sum=0,voice=0,peak=0;
    for(let j=i;j<end;j++){
      const ch=j%CHANNELS,x=samples[j];
      low[ch]+=hp*(x-low[ch]);band[ch]+=lp*(x-low[ch]-band[ch]);
      sum+=x*x;voice+=band[ch]*band[ch];peak=Math.max(peak,Math.abs(x));
    }
    out.push({t:round(i/(RATE*CHANNELS)),rmsDb:powerDb(sum/(end-i)),voiceBandDb:powerDb(voice/(end-i)),peakDb:db(peak)});
  }
  return out;
}
function alignedPower(tracks,start,end,key,field='effectiveActivity'){
  if(end<=start)return 0;
  return tracks.reduce((sum,c)=>{
    const a=Math.max(start,c.timelineRange[0]),b=Math.min(end,c.timelineRange[1]);
    return b>a?sum+weightedPower(c[field]??[],a,b,key,c.timelineRange[0],ACTIVITY_STEP)*(b-a)/(end-start):sum;
  },0);
}
function continuity(clips,duration,mix){
  const tracks=clips.filter(c=>!c.background&&c.hasAudio&&c.effectiveActivity?.length);
  const times=[...new Set(tracks.flatMap(c=>c.timelineRange))].filter(t=>t>=.1&&t<=duration-.1).sort((a,b)=>a-b);
  return times.map(t=>{
    const before=powerDb(alignedPower(tracks,t-.1,t,'rmsDb')),after=powerDb(alignedPower(tracks,t,t+.1,'rmsDb'));
    const frame=Math.round(t*RATE)*CHANNELS;
    const jump=Math.max(...Array.from({length:CHANNELS},(_,ch)=>Math.abs((mix[frame+ch]??0)-(mix[frame-CHANNELS+ch]??0))));
    return {time:t,beforeRmsDb:before,afterRmsDb:after,changeDb:round(after-before),mixedSampleStepDb:db(jump),
      beforeIds:tracks.filter(c=>c.timelineRange[0]<t&&c.timelineRange[1]>=t).map(c=>c.id??c.path),
      afterIds:tracks.filter(c=>c.timelineRange[0]<=t&&c.timelineRange[1]>t).map(c=>c.id??c.path)};
  });
}
export function proposeSignalMix(clips,duration,options){
  const {bedId,controlIds,start=0,end=duration,baseGain=.38,minGain=.08,targetDb=-8,thresholdDb=-42,
    attack=.25,release=.9,hold=.35,lookahead=.15}=options??{};
  const numeric=[start,end,baseGain,minGain,targetDb,thresholdDb,attack,release,hold,lookahead];
  if(!numeric.every(Number.isFinite)||!bedId||!Array.isArray(controlIds)||!controlIds.length||controlIds.some(id=>typeof id!=='string'||!id||id===bedId)||start<0||end>duration+1e-6||end-start<.5||baseGain<=0||baseGain>4||minGain<=0||minGain>baseGain||targetDb>0||targetDb< -40||thresholdDb< -90||thresholdDb> -5||attack<.05||release<.1||hold<0||lookahead<0||Math.max(attack,release,hold,lookahead)>10)throw Error('invalid signal mix options');
  const beds=clips.filter(c=>c.id===bedId);
  const bed=beds[0];
  if(beds.length!==1||!bed?.background||!/^root\.\d+$/.test(bed.path)||bed.kind!=='audio'||bed.timelineRange[0]!==0||Math.abs(bed.timelineRange[1]-duration)>1e-5||!bed.sourceActivity?.length||!(bed.volume>0)||bed.mutedByAncestor||bed.rate!==1)throw Error('signal mix requires one decoded, unmuted, continuous root audio bed covering the timeline');
  const controls=clips.filter(c=>controlIds.includes(c.id));
  if(controlIds.some(id=>!controls.some(c=>c.id===id))||controls.some(c=>c.background||!c.hasAudio||!c.effectiveActivity?.length||c.rate!==1||c.mutedByAncestor||c.volume===0))throw Error('signal mix controls must be explicitly named, decoded, audible non-background 1x tracks');
  const original=Array.isArray(bed.gain)?bed.gain:[[0,bed.gain??1]];
  const curve=original.filter(p=>p[0]<start).map(p=>[...p]);
  curve.push([start,round(gainAt(bed.gain,start))]);
  let smoothed=20*Math.log10(Math.max(1e-6,gainAt(bed.gain,start))),heldUntil=-1,active=false;
  const evidence=[];
  for(let i=1;start+i*ACTIVITY_STEP<end-1e-8;i++){
    const t=start+i*ACTIVITY_STEP,a=Math.max(start,t+lookahead-.15),b=Math.min(end,t+lookahead+.05);
    const voice=powerDb(alignedPower(controls,a,b,'voiceBandDb')),fg=powerDb(alignedPower(controls,a,b,'rmsDb'));
    const music=powerDb(alignedPower([bed],Math.max(start,t-.1),Math.min(end,t+.1),'rmsDb','sourceActivity'))+20*Math.log10(bed.volume);
    const musicBand=powerDb(alignedPower([bed],Math.max(start,t-.1),Math.min(end,t+.1),'voiceBandDb','sourceActivity'))+20*Math.log10(bed.volume);
    // Hysteresis, hold and lookahead avoid riding each word or short pause.
    const detected=voice>=(active?thresholdDb-4:thresholdDb);
    if(detected)heldUntil=t+hold;
    active=detected||t<heldUntil;
    let target=baseGain;
    if(active&&detected)target=Math.max(minGain,Math.min(baseGain,10**(Math.min(fg+targetDb-music,voice+targetDb-musicBand)/20)));
    else if(active)target=Math.max(minGain,Math.min(baseGain,10**(smoothed/20)));
    const targetLog=20*Math.log10(target),tau=targetLog<smoothed?attack:release;
    smoothed+=(targetLog-smoothed)*(1-Math.exp(-ACTIVITY_STEP/tau));
    // Smoothly join preserved authorial gain at the range's trailing edge.
    const edge=Math.min(1,(end-t)/Math.max(.5,release));
    const value=edge*10**(smoothed/20)+(1-edge)*gainAt(bed.gain,end);
    curve.push([round(t),round(Math.min(4,value))]);
    evidence.push({t:round(t),controlRmsDb:fg,controlVoiceBandDb:voice,bedSourceRmsDb:music,detected,active,targetGain:round(target),gain:round(value)});
  }
  curve.push([round(end),round(gainAt(bed.gain,end))],...original.filter(p=>p[0]>end).map(p=>[...p]));
  // Keep strictly increasing times even when caller provides sub-microsecond bounds.
  const gain=curve.filter((p,i)=>i===0||p[0]>curve[i-1][0]);
  return {bedId,controlIds,start,end,parameters:{baseGain,minGain,targetDb,thresholdDb,attack,release,hold,lookahead},gain,evidence,
    method:'offline RMS sidechain with approximate voice-band activity, 50ms steps, lookahead/hysteresis/hold/exponential attack and release; captions not used; activity is not speech recognition; replace bed gain, do not multiply'};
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
  const rows=report.clips.length+2+(report.signalMix?1:0),h=60+rows*64;
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/><g font-family="Arial,sans-serif" fill="#152a39"><text x="14" y="24" font-size="16">Audio inspection · ${esc(report.document)} · ${duration.toFixed(2)}s</text><text x="14" y="42" font-size="11">Gray = source RMS; green = applied gain; blue = estimated combined signal. ${report.diagnostics.length} diagnostics.</text>`;
  for(let t=0;t<=duration;t+=Math.max(1,Math.ceil(duration/10))){
    svg+=`<line x1="${x(t)}" x2="${x(t)}" y1="55" y2="${h-8}" stroke="#e3e7ea"/><text x="${x(t)}" y="54" font-size="10">${t}s</text>`;
  }
  function wave(points,start,y,color){return points.map(p=>{const a=Math.max(0,Math.min(24,(p.rmsDb+65)*24/65));const xx=x(start+p.t);return `<line x1="${xx}" x2="${xx}" y1="${y-a}" y2="${y+a}" stroke="${color}" stroke-width="2"/>`;}).join('');}
  report.clips.forEach((c,i)=>{
    const y=85+i*64;
    svg+=`<text x="12" y="${y-5}" font-size="11">${esc(((c.scene||'root')+' / '+(c.id||c.path)).slice(0,45))}</text><text x="12" y="${y+10}" font-size="10" fill="#526373">${esc(basename(c.src||'(unresolved)'))} · ${c.timelineRange[0].toFixed(2)}–${c.timelineRange[1].toFixed(2)}s</text><rect x="${x(c.timelineRange[0])}" y="${y-26}" width="${Math.max(1,x(c.timelineRange[1])-x(c.timelineRange[0]))}" height="52" rx="3" fill="#eaf0f1"/>${wave(c.sourceSignal??[],c.timelineRange[0],y,'#9ca6ad')}${wave(c.effectiveSignal??[],c.timelineRange[0],y,'#22835e')}`;
    for(const cue of c.sourceCues??[])svg+=`<rect x="${x(cue.timelineRange[0])}" y="${y+20}" width="${Math.max(1,x(cue.timelineRange[1])-x(cue.timelineRange[0]))}" height="5" fill="#d2a14c"><title>${esc(cue.text)}</title></rect>`;
    if(c.effectiveMetrics)svg+=`<text x="12" y="${y+23}" font-size="10" fill="#526373">RMS ${c.effectiveMetrics.rmsDb.toFixed(1)} dB · LUFS ${c.effectiveMetrics.integratedLufs??'n/a'}</text>`;
  });
  let y=85+report.clips.length*64;
  svg+=`<text x="12" y="${y}" font-size="12">Caption cues</text>`;
  for(const c of report.captions)svg+=`<rect x="${x(c.start)}" y="${y-11}" width="${Math.max(1,x(c.end)-x(c.start))}" height="22" rx="3" fill="#d2a14c"><title>${esc(c.text)}</title></rect>`;
  y+=64;svg+=`<text x="12" y="${y}" font-size="12">Estimated mix</text>${wave(report.estimatedMix.signal,0,y,'#3278a3')}`;
  for(const b of report.audioContinuity?.boundaries??[]){
    svg+=`<line x1="${x(b.time)}" x2="${x(b.time)}" y1="${y-27}" y2="${y+27}" stroke="#d2a14c" stroke-opacity=".7"><title>${b.time}s: foreground change ${b.changeDb} dB</title></line>`;
  }
  if(report.signalMix){
    y+=64;
    const points=report.signalMix.gain.filter(p=>p[0]<=duration).map(p=>`${x(p[0])},${y+20-Math.min(4,p[1])*10}`).join(' ');
    svg+=`<text x="12" y="${y}" font-size="12">Proposed signal gain</text><polyline points="${points}" fill="none" stroke="#22835e" stroke-width="2"/>`;
    for(const e of report.signalMix.evidence.filter(e=>e.active))svg+=`<rect x="${x(e.t)}" y="${y+23}" width="${Math.max(.5,x(e.t+.05)-x(e.t))}" height="4" fill="#d2a14c"/>`;
  }
  svg+='</g></svg>';
  return svg;
}
export async function inspectAudio(file,output,mixOptions) {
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
  const report={version:1,document:basename(file),fps,durationSeconds:seconds,analysis:{sampleRate:RATE,channels:CHANNELS,bucketSeconds:STEP,method:'decoded local PCM; linear frame gain and source-time sampling; combined signal estimate, not rendered playback',gainRange:[0,4],activityBucketSeconds:ACTIVITY_STEP,activityMethod:'actual decoded stereo RMS, peak and approximate 180–4000 Hz band energy; not VAD or transcript',spectralBandsHz:BAND_EDGES,spectrumMethod:'centered Hann FFT sample per 250ms bucket; stereo mean band power; 16 kHz decode limits bandwidth to 8 kHz',loudnessMethod:'FFmpeg EBU R128 on 16 kHz decoded timeline samples; null for silence or insufficient duration',comparisonMethod:'time-aligned power sum across active tracks; cue-linked mixed source or declared narration is a speech proxy, not isolated speech; no perceptual masking or audibility verdict'},diagnostics,clips:[],captions:[],estimatedMix:null};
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
      item.sourceActivity=activityBins(raw);item.effectiveActivity=activityBins(effective);
      item.sourceMetrics=loudness(raw,item.sourceSignal);item.effectiveMetrics=loudness(effective,item.effectiveSignal);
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
  report.trackComparison=compareTracks(report.clips,seconds);
  report.audioContinuity={method:"100ms adjacent non-background RMS at track boundaries; plus mixed sample step at boundaries; review suggested seams, not proof of clicks or speech",boundaries:continuity(report.clips,seconds,mix)};
  if(mixOptions!==undefined)report.signalMix=proposeSignalMix(report.clips,seconds,mixOptions);
  report.estimatedMix={signal,metrics:loudness(mix,signal),quietRanges:quietRanges(signal,seconds),quietThresholdDb:-50,peakDb:db(peak),samplesAboveFullScale:clipped};
  // Report cache paths only, never change video.md or generated subtitle/media assets.
  const json=join(dir,'audio-report.json'),svg=join(dir,'audio-timeline.svg');
  writeFileSync(json,JSON.stringify(report,null,2)+'\n');writeFileSync(svg,makeSvg(report));
  return {report:json,timeline:svg,durationSeconds:seconds,clips:clips.length,diagnostics:diagnostics.length,estimatedPeakDb:report.estimatedMix.peakDb,samplesAboveFullScale:clipped};
}
