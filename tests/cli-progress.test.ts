import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..');
const cli=join(root,'bin/markcut');
function callback(dir:string) {
 mkdirSync(dir,{recursive:true});
 const script=join(dir,'callback.cjs');
 writeFileSync(script,`const [dir,phase,message,completed,total]=process.argv.slice(2);
 const fs=require('node:fs');fs.writeFileSync(require('node:path').join(dir,process.pid+'.json'),
 JSON.stringify({phase,message,...(completed&&total?{completed:Number(completed),total:Number(total)}:{})}));`);
 return JSON.stringify([process.execPath,script,dir,'{phase}','{message}','{completed}','{total}']);
}
async function records(dir:string,ready:(events:any[])=>boolean) {
 for(let i=0;i<100;i++){
  const files=readdirSync(dir).filter(f=>f.endsWith('.json'));
  const events=files.flatMap(f=>{try{return [JSON.parse(readFileSync(join(dir,f),'utf8'))]}catch{return []}});
  if(ready(events))return events;
  await new Promise(r=>setTimeout(r,25));
 }
 return [];
}
it('streams compile and resolve progress without changing compiled artifacts or default output',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-progress-'));
 try{
  const md=join(dir,'video.md');
  writeFileSync(md,'# video\nseed:42 width:640 height:480 fps:30 layout:series\n\n## scene\nduration:1\n');
  const run=(cmd:string,output:string,flags:string[])=>spawnSync(process.execPath,[cli,cmd,md,'--output',output,...flags],{encoding:'utf8',timeout:20000});
  const a=run('compile',join(dir,'a.json'),[]);
  const callbacks=join(dir,'compile-events');
  const b=run('compile',join(dir,'b.json'),['--log',callback(callbacks)]);
  expect(a.status,a.stderr).toBe(0);expect(b.status,b.stderr).toBe(0);
  expect(a.stderr).not.toContain('\"type\":\"progress\"');
  expect(b.stderr).not.toContain('\"type\":\"progress\"');
  expect((await records(callbacks,events=>events.length>=3)).map(x=>x.phase).sort()).toEqual(['compile','compile','parse']);
  const withoutGeneratedIds=(value:unknown)=>JSON.parse(JSON.stringify(value,(key,val)=>key==='id'?undefined:val));
  expect(withoutGeneratedIds(JSON.parse(readFileSync(join(dir,'a.json'),'utf8')))).toEqual(withoutGeneratedIds(JSON.parse(readFileSync(join(dir,'b.json'),'utf8'))));
  const resolvedCallbacks=join(dir,'resolve-events');
  const r=run('resolve',join(dir,'resolved.json'),['--compile','--log',callback(resolvedCallbacks)]);
  expect(r.status,r.stderr).toBe(0);
  expect(r.stderr).not.toContain('Resolving:');
  expect((await records(resolvedCallbacks,events=>events.some(x=>x.phase==="resolve")&&new Set(events.map(x=>x.phase)).size>=7)).map(x=>x.phase)).toEqual(expect.arrayContaining(['parse','includes','media','duration','compile','route','resolve']));
  expect(run('compile',join(dir,'bad.json'),['--log','invalid']).status).not.toBe(0);
  expect(run('compile',join(dir,'nonexistent-callback.json'),['--log',JSON.stringify(['/nonexistent/progress-command','{message}'])]).status).toBe(0);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
it('streams actual normalization progress without changing Vision stdout JSON',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-progress-vision-'));
 try{
  const media=join(dir,'media');mkdirSync(media);
  const generated=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=640x480:d=0.5','-c:v','libx264','-y',join(media,'clip.mp4')],{encoding:'utf8'});
  expect(generated.status,generated.stderr).toBe(0);
  const callbacks=join(dir,'vision-events');
  const result=spawnSync(process.execPath,[cli,'vision',media,'--normalize-only','--log',callback(callbacks)],{encoding:'utf8',timeout:20000});
  expect(result.status,result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe('PASS');
  expect(await records(callbacks,events=>events.some(x=>x.phase==="normalize"&&x.completed===1)&&events.some(x=>x.phase==="metadata"))).toEqual(expect.arrayContaining([
    expect.objectContaining({phase:'metadata'}),
    expect.objectContaining({phase:'normalize',completed:1,total:1}),
  ]));
 }finally{rmSync(dir,{recursive:true,force:true})}
});


it('reports only crossed render quarters, independent of frame count',async()=>{
 const {renderMilestones}=await import('../src/cli-progress.mjs');
 const events:any[]=[];
 const report=renderMilestones((phase:string,message:string,counts:unknown)=>events.push({phase,message,counts}));
 for(let frame=0;frame<=1743;frame++) {report(frame,1743);report(frame,1743);}
 expect(events.map(x=>x.message)).toEqual(['Rendering 25%','Rendering 50%','Rendering 75%']);
 expect(events.map(x=>x.counts.completed)).toEqual([436,872,1308]);
 const sparse:any[]=[];
 const skip=renderMilestones((phase:string,message:string,counts:unknown)=>sparse.push(message));
 for(const frame of [0,5,80,70,80,100])skip(frame,100);
 expect(sparse).toEqual(['Rendering 80%']);
 const verbose:any[]=[];
 const detail=renderMilestones((phase:string,message:string)=>verbose.push(message),true);
 for(const frame of [0,1,1,2])detail(frame,2);
 expect(verbose).toEqual(['Rendered 0/2 frames','Rendered 1/2 frames','Rendered 2/2 frames']);
});

it('render CLI emits only high-level progress and never reports success on failure',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-render-progress-'));
 try{
  const md=join(dir,'video.md');
  writeFileSync(md,'# video\nseed:42 width:640 height:480 fps:30 layout:series\n\n## scene\nduration:1\n');
  const fake=join(dir,'npx');
  writeFileSync(fake,'#!/bin/sh\nprintf "Bundling 6%%\\nBundling 100%%\\n"\nfor frame in 0 50 100 436 500 872 1308 1743; do echo "Rendered $frame/1743"; done\nif [ "$FAIL_RENDER" = "1" ]; then echo "Error: test failure" >&2; exit 1; fi\n',{mode:0o755});
  for(const fail of [false,true]){
   const callbacks=join(dir,fail?'failure':'success');
   const result=spawnSync(process.execPath,[cli,'render',md,'--output',join(dir,'out.mp4'),'--log',callback(callbacks)],{encoding:'utf8',timeout:30000,env:{...process.env,PATH:dir+':'+process.env.PATH,FAIL_RENDER:fail?'1':'0'}});
   expect(result.status,result.stderr).toBe(fail?1:0);
   const expected=['Preparing render','Starting video render','Rendering 25%','Rendering 50%','Rendering 75%',...(!fail?['Video render completed']:[])];
   const events=await records(callbacks,events=>events.length>=expected.length);
   expect(events.map(x=>x.message).sort()).toEqual(expected.sort());
   expect(events.every(x=>x.phase==='render')).toBe(true);
   if(fail)expect(result.stderr).toContain('test failure');
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
});
