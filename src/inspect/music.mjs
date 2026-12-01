// Markcut owns the public CLI. Librosa is the bundled offline analysis engine.
import {readFileSync,lstatSync,statSync,realpathSync} from 'node:fs';
import {resolve,dirname,basename,extname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const engine=fileURLToPath(new URL('./music-profile.py',import.meta.url));
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const method='librosa beat/onset; RMS/chroma/MFCC novelty';
const VERSION=2;
function validProfile(x,sha){
 return x?.schema_version===VERSION&&x.sha256===sha&&x.analysis?.method===method&&Array.isArray(x.beat_times_seconds)&&Array.isArray(x.beat_strengths)&&x.beat_strengths.length===x.beat_times_seconds.length&&x.beat_strengths.every(Number.isFinite)&&Array.isArray(x.onset_times_seconds)&&Array.isArray(x.energy_windows)&&Array.isArray(x.candidate_sections);
}
export function inspectMusic(file,output,refresh=false){
 const path=realpathSync(file);
 if(!statSync(path).isFile())throw Error('music source must be a local regular file');
 const out=resolve(output??join(dirname(path),basename(path,extname(path))+'.profile.json'));
 let existing;
 try{existing=lstatSync(out);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(out===path||extname(out)!=='.json'||existing?.isSymbolicLink()||(existing&&(!existing.isFile()||realpathSync(out)===path)))throw Error('output must be a separate JSON file, not source audio or a symlink');
 const sha=hash(path);
 if(existing){
  const x=JSON.parse(readFileSync(out,'utf8'));
  if(x?.analysis?.method!==method||!Array.isArray(x?.beat_times_seconds)||typeof x?.sha256!=='string')throw Error('existing output is not a music profile; choose a separate --output');
  if(validProfile(x,sha)&&!refresh)return {status:'CACHED',path:out,sha256:sha,estimated_bpm:x.estimated_bpm,method};
 }
 const result=spawnSync('uv',['run','--script',engine,path,'--output',out],{encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024});
 if(result.error)throw Error(result.error.code==='ENOENT'?'music inspection requires uv (Python/Librosa engine); install uv or reuse a matching profile':result.error.message);
 if(result.status!==0)throw Error('Librosa analysis failed: '+(result.stderr?.trim()||'exit '+result.status));
 const receipt=JSON.parse(result.stdout.trim());
 const profile=JSON.parse(readFileSync(out,'utf8'));
 if(receipt.sha256!==sha||!validProfile(profile,sha)||hash(path)!==sha)throw Error('music source/profile identity mismatch');
 return {...receipt,estimated_bpm:profile.estimated_bpm,method};
}
