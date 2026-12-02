// Source-time observations only. The model does not choose editorial framing.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {inputQuality,scaleFilter} from "./input-quality.mjs";
export const spatialVersion=2;
export function validateSpatial(value,times){
  const rows=Array.isArray(value?.samples)?value.samples:[];
  const samples=times.map((sourceSeconds,i)=>{
    const matches=rows.filter(r=>r?.frame===i+1);
    if(matches.length!==1||!Array.isArray(matches[0].subjects))return {sourceSeconds,status:'unverified',subjects:[]};
    const subjects=matches[0].subjects.slice(0,12).flatMap(s=>{
      const b=s?.bbox;
      if(typeof s?.label!=='string'||!s.label.trim()||!Array.isArray(b)||b.length!==4||b.some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1)||b[2]<=0||b[3]<=0||b[0]+b[2]>1.000001||b[1]+b[3]>1.000001)return [];
      return [{label:s.label.trim().slice(0,120),bbox:b,confidence:['high','medium','low'].includes(s.confidence)?s.confidence:'low',visibility:['visible','partial','occluded'].includes(s.visibility)?s.visibility:'unknown'}];
    });
    const valid=subjects.length===matches[0].subjects.length;
    return {sourceSeconds,status:valid?'observed':'partial',subjects};
  });
  return {version:spatialVersion,coordinateSpace:'display-oriented normalized xywh',timeBasis:'requested original source seek; decoded frame may differ by one frame',method:'sampled image inference; approximate boxes, not tracking',status:samples.every(s=>s.status==='observed')?'observed':samples.some(s=>s.status!=='unverified')?'partial':'unverified',samples};
}
export async function observeSpatial(file,workDir,times,infer,parse,quality=inputQuality()){
  const dir=mkdtempSync(join(workDir,'spatial-'));
  try{
    const frames=[],observedTimes=[];
    for(const t of times){
      const out=join(dir,`frame-${frames.length+1}.png`);
      // One failed/EOF frame does not discard other observed frames. Use RGB
      // PNG to avoid platform-specific MJPEG range/encoder failures.
      try{
        execFileSync('ffmpeg',['-v','error','-nostdin','-ss',String(t),'-i',file,'-frames:v','1','-vf',scaleFilter(quality.spatial),'-pix_fmt','rgb24','-threads','1','-update','1',out],{timeout:30000,stdio:['ignore','ignore','pipe']});
        if(existsSync(out)&&statSync(out).size>0){frames.push(out);observedTimes.push(t);}
      }catch{}
    }
    if(!frames.length)return validateSpatial(null,times);
    const prompt='Observe the attached ordered still frames. Return ONLY JSON {"samples":[{"frame":1,"subjects":[{"label":"person or meaningful action/object","bbox":[0.1,0.2,0.3,0.4],"confidence":"high|medium|low","visibility":"visible|partial|occluded"}]}]}. Provide one row per attached frame (1-based). Boxes refer to visible pixels of that exact display-oriented frame: normalized x,y,width,height, top-left origin, within 0..1. Identify visible people, faces, hands and meaningful objects/actions, not suggested crops. Do not invent an offscreen object, infer identity, or claim continuous tracking. Empty subjects only if none visible. Frame labels correspond to original requested source seconds: '+JSON.stringify(observedTimes)+'.';
    const observed=validateSpatial(parse(await infer(frames,prompt,undefined,quality)),observedTimes);
    const samples=times.map(t=>observed.samples.find(s=>s.sourceSeconds===t)??{sourceSeconds:t,status:'unverified',subjects:[]});
    return {...observed,samples,status:samples.every(s=>s.status==='observed')?'observed':samples.some(s=>s.status!=='unverified')?'partial':'unverified'};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
