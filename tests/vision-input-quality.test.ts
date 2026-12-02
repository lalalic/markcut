import {it,expect,afterAll} from 'vitest';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {inputQuality,qualityReceipt} from '../src/vision/input-quality.mjs';
const root=resolve(import.meta.dirname,'..'),dir=mkdtempSync(join(tmpdir(),'vision-quality-'));
afterAll(()=>rmSync(dir,{recursive:true,force:true}));
const media=join(dir,'media');mkdirSync(media);
const env={...process.env,MARKCUT_QUEUE_ENABLED:'0'};
delete env.MARKCUT_MAX_VIDEO_DIMENSION;delete env.MARKCUT_MAX_IMAGE_DIMENSION;
const cli=join(root,'src/render/cli.mjs');
const run=(args:string[])=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env,cwd:root,timeout:90000});
const probe=(p:string)=>JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height:format=duration','-of','json',p],{encoding:'utf8'}));
const long=(p:string)=>Math.max(probe(p).streams[0].width,probe(p).streams[0].height);
it('validates presets and legacy default overrides',()=>{
 expect(inputQuality(undefined,{})).toMatchObject({name:'low',image:384,video:360,spatial:384});
 expect(inputQuality('medium',{})).toMatchObject({image:640,video:720,spatial:640});
 expect(inputQuality('high',{})).toMatchObject({image:1080,video:1080,spatial:1080});
 expect(inputQuality('original',{})).toMatchObject({image:null,video:null,spatial:null});
 expect(inputQuality(undefined,{MARKCUT_MAX_VIDEO_DIMENSION:'900'}).video).toBe(900);
 expect(inputQuality('low',{MARKCUT_MAX_VIDEO_DIMENSION:'900'}).video).toBe(360);
 expect(qualityReceipt(inputQuality(undefined,{MARKCUT_MAX_VIDEO_DIMENSION:'900'}),'video')).toBeNull();
 expect(run(['vision',media,'--input-quality=ultra']).status).not.toBe(0);
 expect(run(['vision',media,'--input-quality','ultra']).status).not.toBe(0);
 expect(run(['vision',media,'--input-quality']).status).not.toBe(0);
});
it('normalizes real media at all four quality levels, with distinct reusable proxies and full duration',()=>{
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=s=1280x720:r=4:d=2','-c:v','libx264','-preset','ultrafast',join(media,'clip.mp4')]);
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:s=1280x720','-frames:v','1',join(media,'photo.png')]);
 const seen=new Set<string>();
 for(const [name,image,video] of [['low',384,360],['medium',640,720],['high',1080,1080],['original',1280,1280]] as const){
  const result=run(['vision',media,'--normalize-only',...(name==='low'?[]:['--input-quality',name])]);
  expect(result.status,result.stderr).toBe(0);
  const report=JSON.parse(result.stdout);expect(report.inputQuality).toBe(name);
  for(const item of report.files){
   expect(item.normalized).toBe(true);expect(seen.has(item.path)).toBe(false);seen.add(item.path);
   expect(long(item.path)).toBe(item.kind==='video'?video:image);
   if(item.kind==='video')expect(Number(probe(item.path).format.duration)).toBeCloseTo(2,1);
  }
  const again=run(['vision',media,'--normalize-only','--input-quality',name]);
  expect(again.status,again.stderr).toBe(0);
  expect(JSON.parse(again.stdout).files.map((x:any)=>x.path)).toEqual(report.files.map((x:any)=>x.path));
 }
 expect(long(join(media,'clip.mp4'))).toBe(1280);
},120000);
it('spatial defaults low, sends selected source frame size, and does not reuse low-quality BBox observations for high',()=>{
 const log=join(dir,'spatial.jsonl'),adapter=join(dir,'bbox.mjs');
 writeFileSync(adapter,`import {execFileSync} from 'node:child_process';import {appendFileSync} from 'node:fs';const [q,prompt,...inputs]=process.argv.slice(2);const sizes=inputs.map(p=>JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',p],{encoding:'utf8'})).streams[0]);appendFileSync(${JSON.stringify(log)},JSON.stringify({q,sizes})+'\\n');console.log(JSON.stringify({samples:inputs.map((_,i)=>({frame:i+1,subjects:[{label:'fixture',bbox:[0.2,0.3,0.4,0.5],confidence:'high',visibility:'visible'}]}))}));`);
 const args=['inspect',join(media,'clip.mp4'),'--spatial','--at','0.5','--itt',`"${process.execPath}" "${adapter}" {input_quality} {prompt_quoted} {input}`,'--output',join(dir,'report.json')];
 const low=run(args);expect(low.status,low.stderr).toBe(0);const a=JSON.parse(low.stdout);
 expect(a).toMatchObject({inputQuality:'low',cachedSamples:0,maxDimension:384});
 const high=run([...args,'--input-quality=high']);expect(high.status,high.stderr).toBe(0);const b=JSON.parse(high.stdout);
 expect(b).toMatchObject({inputQuality:'high',cachedSamples:0,maxDimension:1080});
 expect(b.samples).toEqual(a.samples);
 const again=run([...args,'--input-quality','high']);expect(again.status,again.stderr).toBe(0);expect(JSON.parse(again.stdout).cachedSamples).toBe(1);
 const calls=readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x));
 expect(calls.map(x=>[x.q,Math.max(x.sizes[0].width,x.sizes[0].height)])).toEqual([['low',384],['high',1080]]);
},120000);
it('VTT receives resolved quality and source interval; quality change invalidates visual evidence',()=>{
 const log=join(dir,'vtt.jsonl'),adapter=join(dir,'vtt.mjs'),agent=join(dir,'agent.mjs');
 writeFileSync(adapter,`import {appendFileSync} from 'node:fs';import {execFileSync} from 'node:child_process';const [q,dim,file,prompt]=process.argv.slice(2);const size=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',file],{encoding:'utf8'})).streams[0];appendFileSync(${JSON.stringify(log)},JSON.stringify({q,dim,size})+'\\n');console.log('ORIENTATION_CW=0; CONFIDENCE=high\\nObserved scene.');`);
 writeFileSync(agent,`console.log(JSON.stringify({'0to2000':{description:'Scene',vision:'Observed scene.',visionStatus:'observed'}}));`);
 const args=['vision',media,'--pick','clip.mp4','--skip-stt','--vtt',`"${process.execPath}" "${adapter}" {input_quality} {input_max_dimension} {input} {prompt_quoted}`,'--agent',`"${process.execPath}" "${agent}" {prompt}`];
 for(const name of ['low','high','high']){const r=run([...args,'--input-quality',name]);expect(r.status,r.stderr).toBe(0);}
 const calls=readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x));
 expect(calls.map(x=>[x.q,x.dim,Math.max(x.size.width,x.size.height)])).toEqual([['low','360',360],['high','1080',1080]]);
 expect(JSON.parse(readFileSync(join(media,'metadata.json'),'utf8'))['clip.mp4']._visionInputQuality).toBe('high');
},120000);
