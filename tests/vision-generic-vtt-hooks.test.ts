import { describe,it,expect,afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const base=resolve(import.meta.dirname,'..');
const dir=mkdtempSync(join(tmpdir(),'markcut-generic-hooks-'));
const media=join(dir,'media');
const visual=join(dir,'mock-visual.mjs');
const semantic=join(dir,'mock-segment-agent.mjs');
const queueHome=join(dir,'queue');
const queueEnv={...process.env,MARKCUT_QUEUE_HOME:queueHome};
function stopQueue() {
  const pidPath=join(queueHome,'worker.lock','pid');
  if(existsSync(pidPath)) {
    const pid=Number(readFileSync(pidPath,'utf8'));
    if(pid>1)try{process.kill(pid,'SIGTERM');}catch{}
  }
}
afterAll(async()=>{stopQueue();await new Promise(r=>setTimeout(r,300));rmSync(dir,{force:true,recursive:true});});
function queueJobs() {
  const code='const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(JSON.stringify(db.prepare("SELECT command,timeout,status FROM jobs").all()));db.close()';
  return JSON.parse(execFileSync(process.execPath,['-e',code,join(queueHome,'queue.sqlite')],{encoding:'utf8'}));
}
it('generic --vtt/--itt plus --agent uses the existing STT→semantic segment workflow, no backend flag',async()=>{
  mkdirSync(media,{recursive:true});
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi',
    '-i','testsrc=size=320x240:rate=8:duration=4','-f','lavfi','-i',
    'sine=frequency=440:sample_rate=44100:duration=4','-c:v','libx264','-pix_fmt',
    'yuv420p','-c:a','aac','-shortest',join(media,'clip.mp4')]);
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi',
    '-i','color=c=blue:s=80x60','-frames:v','1',join(media,'photo.png')]);
  writeFileSync(join(media,'clip.vtt'),'WEBVTT\n\n00:00.000 --> 00:01.500\n骑行刚开始。\n\n00:02.000 --> 00:03.700\n嘿 Neo，这里是一个重要镜头。\n');
  writeFileSync(visual,[
    'const args=process.argv.slice(2);',
    'const prompt=args[args.indexOf("--prompt")+1];',
    'const sample=args.includes("--sample-interval")?args[args.indexOf("--sample-interval")+1]:null;',
    'if(sample && sample!=="2")process.exit(14);',
    'const input=args[args.indexOf("--input")+1];',
    'if(prompt.startsWith("Observe the attached ordered still frames.")){const times=JSON.parse(prompt.match(/original requested source seconds: (\\[[^\\]]+\\])/)[1]);console.log(JSON.stringify({samples:times.map((_,i)=>({frame:i+1,subjects:[{label:"test subject",bbox:[0.6,0.2,0.2,0.4],confidence:"high",visibility:"visible"}]}))}));process.exit(0);}',
    'if(input.includes("_seg_")){const {execFileSync}=await import("node:child_process");if(!execFileSync("ffprobe",["-v","error","-select_streams","a:0","-show_entries","stream=index","-of","csv=p=0",input],{encoding:"utf8"}).trim())process.exit(21);if(!prompt.includes("Original source interval:"))process.exit(22);}',
    'console.log("Recognized landscape from WebHelm-style ITT/VTT hook. " + prompt.slice(0,60)+" "+ "a".repeat(700)+" END_EVIDENCE");',
  ].join('\n'));
  writeFileSync(semantic,[
    'const args=process.argv.slice(2);',
    'const prompt=args[args.indexOf("--prompt")+1];',
    'if(!prompt.includes("嘿 Neo"))process.exit(12);',
    'console.log(JSON.stringify({"0to2000":{description:"intro"},',
    '"2000to4000":{description:"important source moment",instructions:[{utterance:"嘿 Neo，这里是一个重要镜头",intent:"emphasize later",time_seconds:2.2,confidence:"high"}]}}));',
  ].join('\n'));
  const escaped=(path:string)=>JSON.stringify(path);
  const itm='node '+escaped(visual)+' --input {input} --prompt {prompt_quoted}';
  const vtt=itm+' --sample-interval {sample_interval}';
  const agent='node '+escaped(semantic)+' --prompt {prompt}';
  const eventsPath=join(dir,'progress.jsonl');
  const callback=join(dir,'progress.mjs');
  writeFileSync(callback,'import {appendFileSync} from "node:fs";const [path,phase,message,completed,total]=process.argv.slice(2);appendFileSync(path,JSON.stringify({phase,message,completed,total})+"\\n");');
  const args=[join(base,'src/render/cli.mjs'),'vision',media,
    '--log',JSON.stringify([process.execPath,callback,eventsPath,'{phase}','{message}','{completed}','{total}']),
    '--vtt',vtt,'--itt',itm,'--agent',agent,
    '--instruct','请按嘿 Neo 规则理解语义，并保留原视频时点。',
    '--vtt-sample-interval','2'];
  execFileSync(process.execPath,args,{cwd:base,timeout:200000,encoding:'utf8',env:queueEnv});
  let events:any[]=[];
  for(let i=0;i<100;i++){
    if(existsSync(eventsPath))events=readFileSync(eventsPath,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    if(events.length>=5)break;
    await new Promise(r=>setTimeout(r,25));
  }
  expect(events.map(e=>e.message).sort()).toEqual(['Extracting source metadata','Discovered 2 media files','Processing photo.png (1/2)','Processing clip.mp4 (2/2)','Vision completed (2/2 media files processed)'].sort());
  expect(events.find(e=>e.message.startsWith('Vision completed'))).toMatchObject({completed:'2',total:'2'});
  const inference=queueJobs().filter((job:any)=>job.command.includes('mock-visual.mjs')||job.command.includes('mock-segment-agent.mjs'));
  expect(inference.length).toBeGreaterThanOrEqual(3);
  expect(inference.every((job:any)=>job.timeout===0&&job.status==='completed')).toBe(true);
  expect(queueJobs().some((job:any)=>job.timeout>0)).toBe(true);
  const meta=JSON.parse(readFileSync(join(media,'metadata.json'),'utf8'));
  expect(meta['photo.png'].perception.desc).toContain('Recognized landscape');
  expect(meta['photo.png'].perception.spatial).toMatchObject({status:'observed',samples:[{sourceSeconds:0,subjects:[{bbox:[0.6,0.2,0.2,0.4]}]}]});
  expect(meta['clip.mp4'].perception.spatial.status).toBe('observed');
  expect(meta['clip.mp4'].perception.spatial.samples.length).toBeGreaterThan(1);
  expect(meta['clip.mp4'].perception.subtitle).toBe('clip.vtt');
  expect(meta['clip.mp4'].perception.desc).toContain('Recognized landscape');
  expect(meta['clip.mp4'].perception.desc).toContain('END_EVIDENCE');
  expect(meta['clip.mp4'].perception.speechStatus).toBe('supplied');
  expect(Object.keys(meta['clip.mp4'].perception.segments)).toEqual(['0to2000','2000to4000']);
  expect(meta['clip.mp4'].perception.segments['0to2000'].vision).toContain('END_EVIDENCE');
  expect(meta['clip.mp4'].perception.segments['0to2000'].subtitle).toContain('骑行刚开始');
  expect(meta['clip.mp4'].perception.segments['2000to4000'].instructions).toEqual([
    {utterance:'嘿 Neo，这里是一个重要镜头',intent:'emphasize later',time_seconds:2.2,confidence:'high'},
  ]);
});

it('accepts sparse and overlapping semantic intervals without requiring full coverage',()=>{
  const other=join(dir,'sparse-semantic');
  mkdirSync(other,{recursive:true});
  execFileSync('cp',[join(media,'clip.mp4'),join(other,'clip.mp4')]);
  execFileSync('cp',[join(media,'clip.vtt'),join(other,'clip.vtt')]);
  const sparse=join(dir,'sparse-agent.mjs');
  writeFileSync(sparse,'console.log(JSON.stringify({"500to1500":{description:"first"},"2000to3000":{description:"second"},"2500to3500":{description:"overlapping moment"}}))');
  const itm='node '+JSON.stringify(visual)+' --input {input} --prompt {prompt_quoted}';
  const args=[join(base,'src/render/cli.mjs'),'vision',other,
    '--vtt',itm,'--itt',itm,'--agent','node '+JSON.stringify(sparse)+' --prompt {prompt}'];
  execFileSync(process.execPath,args,{cwd:base,timeout:90000,encoding:'utf8',env:queueEnv});
  const meta=JSON.parse(readFileSync(join(other,'metadata.json'),'utf8'));
  expect(Object.keys(meta['clip.mp4'].perception.segments)).toEqual(['500to1500','2000to3000','2500to3500']);
});

it.each(['1000to1000','2000to1000','3000to5000','-100to1000'])('rejects invalid source interval %s',(range)=>{
  const other=join(dir,'invalid-range-'+range);
  mkdirSync(other,{recursive:true});
  execFileSync('cp',[join(media,'clip.mp4'),join(other,'clip.mp4')]);
  execFileSync('cp',[join(media,'clip.vtt'),join(other,'clip.vtt')]);
  const invalid=join(other,'invalid-agent.mjs');
  writeFileSync(invalid,'console.log('+JSON.stringify(JSON.stringify({[range]:{description:'invalid'}}))+')');
  const itm='node '+JSON.stringify(visual)+' --input {input} --prompt {prompt_quoted}';
  const args=[join(base,'src/render/cli.mjs'),'vision',other,
    '--vtt',itm,'--itt',itm,'--agent','node '+JSON.stringify(invalid)+' --prompt {prompt}'];
  expect(()=>execFileSync(process.execPath,args,{cwd:base,timeout:90000,encoding:'utf8',stdio:'pipe',env:queueEnv}))
    .toThrow(/Invalid Agent segment entry|Agent segment range must be within the original source/);
});

it('full Vision corrects confirmed source orientation without an opt-in and refreshes proxies',()=>{
  const other=join(dir,'orientation');
  mkdirSync(other,{recursive:true});
  const movie=join(other,'clip.mp4'), photo=join(other,'photo.png');
  execFileSync('cp',[join(media,'clip.mp4'),movie]);
  execFileSync('cp',[join(media,'clip.vtt'),join(other,'clip.vtt')]);
  execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=size=160x80','-frames:v','1',photo]);
  const model=join(dir,'orientation-model.mjs');
  writeFileSync(model,'const p=process.argv[process.argv.indexOf("--prompt")+1];if(!p.includes("ORIENTATION_CW"))process.exit(10);console.log("ORIENTATION_CW=90; CONFIDENCE=high\\nA clear asymmetric landscape.");');
  const itm='node '+JSON.stringify(model)+' --input {input} --prompt {prompt_quoted}';
  const agent='node '+JSON.stringify(semantic)+' --prompt {prompt}';
  const args=[join(base,'src/render/cli.mjs'),'vision',other,'--vtt',itm,'--itt',itm,'--agent',agent,'--instruct','嘿 Neo'];
  const audio=(p:string)=>execFileSync('ffmpeg',['-v','error','-i',p,'-map','0:a:0','-c','copy','-f','md5','-'],{encoding:'utf8'});
  const dims=(p:string)=>execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0',p],{encoding:'utf8'}).trim();
  const beforeAudio=audio(movie);
  execFileSync(process.execPath,args,{cwd:base,timeout:90000,encoding:'utf8',env:queueEnv});
  const meta=JSON.parse(readFileSync(join(other,'metadata.json'),'utf8'));
  expect(meta['photo.png'].orientation.status).toBe('corrected');
  expect(meta['clip.mp4'].orientation.status).toBe('corrected');
  expect(dims(photo)).toBe('80,160');
  expect(dims(movie)).toBe('240,320');
  expect(dims(join(other,meta['clip.mp4'].normalized))).toBe('240,320');
  expect(meta['clip.mp4'].duration).toBe(4);
  expect(audio(movie)).toBe(beforeAudio);
  expect(meta['clip.mp4'].perception.desc).not.toContain('ORIENTATION_CW');
  const after=readFileSync(movie);
  execFileSync(process.execPath,args,{cwd:base,timeout:90000,encoding:'utf8',env:queueEnv});
  expect(readFileSync(movie).equals(after)).toBe(true);
});

it('invalid semantic Agent response does not silently fall back to code-selected boundaries',()=>{
  const other=join(dir,'bad-semantic');
  mkdirSync(other,{recursive:true});
  execFileSync('cp',[join(media,'clip.mp4'),join(other,'clip.mp4')]);
  writeFileSync(join(other,'clip.vtt'),['WEBVTT','','00:00.000 --> 00:02.000','骑行。','','00:02.000 --> 00:04.000','嘿 Neo 保留这段。'].join(String.fromCharCode(10)));
  const bad=join(dir,'bad-agent.mjs');
  writeFileSync(bad,'console.log("not JSON")');
  const itm='node '+JSON.stringify(visual)+' --input {input} --prompt {prompt_quoted}';
  const args=[join(base,'src/render/cli.mjs'),'vision',other,
    '--vtt',itm,'--itt',itm,'--agent','node '+JSON.stringify(bad)+' --prompt {prompt}',
    '--instruct','嘿 Neo'];
  expect(()=>execFileSync(process.execPath,args,{cwd:base,timeout:90000,stdio:'pipe',env:queueEnv}))
    .toThrow();
  const meta=JSON.parse(readFileSync(join(other,'metadata.json'),'utf8'));
  expect(meta['clip.mp4']?.perception?.segments).toBeUndefined();
});

it('obsolete provider switch is rejected instead of silently becoming a prompt override',()=>{
  const folder=join(dir,'invalid-option');
  mkdirSync(folder,{recursive:true});
  expect(()=>execFileSync(process.execPath,[join(base,'src/render/cli.mjs'),'vision',folder,'--backend','deepseek'],{cwd:base,encoding:'utf8',stdio:'pipe'}))
    .toThrow(/Unknown vision option: --backend/);
});
