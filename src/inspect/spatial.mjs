// On-demand, source-time observation. Never modifies source media or the edit.
import {existsSync,lstatSync,readFileSync,writeFileSync,renameSync,rmSync,mkdtempSync,realpathSync} from 'node:fs';
import {join,dirname,basename,extname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {IMAGE_EXTS,VIDEO_EXTS,DEFAULT_ITT_CLI,PROFILE_CACHE_KEY} from '../config.mjs';
import {observeSpatial,spatialVersion,validateSpatial} from '../vision/spatial.mjs';
import {runITT,looseJSONParse} from '../vision/cli.mjs';

import {inputQuality} from "../vision/input-quality.mjs";
import {spatialSourceFingerprint} from "../vision/source-fingerprint.mjs";
const atomic = (path,value) => {
  const temp=join(dirname(path),'.spatial-'+randomUUID()+'.tmp');
  try { writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'}); renameSync(temp,path); }
  finally { rmSync(temp,{force:true}); }
};
function readMetadata(path){
  if(!existsSync(path))return null;
  if(!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink())throw Error('Spatial metadata must be a regular file');
  const metadata=JSON.parse(readFileSync(path,'utf8'));
  if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw Error('Invalid source metadata');
  return metadata;
}
export function parseSpatialTimes(text,duration,isImage){
  const parts=String(text).split(',');
  if(parts.length>24||parts.some(p=>!p.trim()||!/^\d+(?:\.\d+)?$/.test(p.trim())))throw Error('Provide 1–24 comma-separated nonnegative source seconds');
  const values=parts.map(Number);
  if(values.some(t=>!Number.isFinite(t)||(isImage?t!==0:t>=duration)))throw Error('Spatial timestamp outside source duration (image: 0 only)');
  return [...new Set(values)].sort((a,b)=>a-b);
}
export async function inspectSpatial(input,at,output,progress=()=>{},quality=inputQuality()){
  if(!lstatSync(input).isFile()||lstatSync(input).isSymbolicLink())throw Error('Spatial input must be a regular source media file');
  const file=realpathSync(input),ext=extname(file).toLowerCase(),isImage=IMAGE_EXTS.has(ext);
  if(!isImage&&!VIDEO_EXTS.has(ext))throw Error('Spatial input must be an image or video source');
  const duration=isImage?0:Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],{encoding:'utf8',timeout:15000}).trim());
  if(!isImage&&(!Number.isFinite(duration)||duration<=0))throw Error('Source has no usable duration');
  const times=parseSpatialTimes(at,duration,isImage),sourceFingerprint=spatialSourceFingerprint(file);
  const cacheKey=createHash('sha256').update(JSON.stringify([spatialVersion,file,sourceFingerprint,DEFAULT_ITT_CLI,PROFILE_CACHE_KEY,quality])).digest('hex');
  const metaPath=join(dirname(file),'metadata.json'),name=basename(file);
  if(output){
    const target=join(realpathSync(dirname(resolve(output))),basename(output));
    if(extname(target).toLowerCase()!=='.json'||target===metaPath||target===file||(existsSync(target)&&(!lstatSync(target).isFile()||lstatSync(target).isSymbolicLink()||lstatSync(target).nlink!==1)))throw Error('Spatial output must be a separate regular JSON file');
    output=target;
  }
  const existingMetadata=readMetadata(metaPath);
  const prior=existingMetadata?.[name]?.perception?.spatial ?? (output&&existsSync(output)?JSON.parse(readFileSync(output,"utf8")):null);
  const validPrior=prior?.cacheKey===cacheKey&&prior?.sourceFingerprint===sourceFingerprint&&Array.isArray(prior.samples);
  const normalizeCached = sample => {
    if(!sample||!Number.isFinite(sample.sourceSeconds)||sample.sourceSeconds<0||
      (isImage?sample.sourceSeconds!==0:sample.sourceSeconds>=duration)||
      !['observed','partial','unverified'].includes(sample.status)||!Array.isArray(sample.subjects))return null;
    const row=validateSpatial({samples:[{frame:1,subjects:sample.subjects}]},[sample.sourceSeconds]).samples[0];
    return {...row,status:sample.status==='observed'?row.status:sample.status,subjects:sample.status==='unverified'?[]:row.subjects};
  };
  const reusable = sample => normalizeCached(sample)?.status==='observed';
  const samples=new Map(validPrior?prior.samples.map(normalizeCached).filter(Boolean).map(s=>[s.sourceSeconds,s]):[]);
  const missing=times.filter(t=>!reusable(samples.get(t)));
  const dir=mkdtempSync(join(tmpdir(),'markcut-spatial-'));
  try{
    for(let i=0;i<missing.length;i+=6){
      const batch=missing.slice(i,i+6);
      progress('inspect',`Spatial source observation ${name}: ${batch.join(', ')}s`);
      let result;
      try{result=await observeSpatial(file,dir,batch,runITT,looseJSONParse,quality);}
      catch(error){console.error('Spatial observation unavailable:',error.message);result=validateSpatial(null,batch);}
      for(const sample of result.samples)samples.set(sample.sourceSeconds,sample);
    }
    if(spatialSourceFingerprint(file)!==sourceFingerprint)throw Error('Source changed during spatial inference');
    const aggregate=rows=>({version:spatialVersion,coordinateSpace:'display-oriented normalized xywh',timeBasis:'requested original source seek; decoded frame may differ by one frame',method:'sampled image inference; approximate boxes, not tracking',status:rows.every(s=>s.status==='observed')?'observed':rows.some(s=>s.status!=='unverified')?'partial':'unverified',samples:rows,inputQuality:quality.name,maxDimension:quality.spatial,cacheKey,sourceFingerprint});
    // Re-read current metadata after inference. Do not manufacture Visioner evidence or
    // overwrite an unrelated file's metadata. Editor owns this post-Visioner operation.
    const metadata=readMetadata(metaPath),entry=metadata?.[name];
    const metadataUpdated=!!entry?.perception&&typeof entry.perception==='object'&&!Array.isArray(entry.perception);
    if(metadataUpdated){
      const current=entry.perception.spatial;
      if(current?.cacheKey===cacheKey&&current?.sourceFingerprint===sourceFingerprint&&Array.isArray(current.samples)){
        for(const raw of current.samples){const sample=normalizeCached(raw);if(sample&&(!samples.has(sample.sourceSeconds)||(!reusable(samples.get(sample.sourceSeconds))&&reusable(sample))))samples.set(sample.sourceSeconds,sample);}
      }
      entry.perception.spatial=aggregate([...samples.values()].sort((a,b)=>a.sourceSeconds-b.sourceSeconds));
      atomic(metaPath,metadata);
    }
    const report={source:name,...aggregate(times.map(t=>samples.get(t))),cachedSamples:times.length-missing.length,metadataUpdated};
    if(output)atomic(output,report);
    return report;
  }finally{rmSync(dir,{recursive:true,force:true});}
}
