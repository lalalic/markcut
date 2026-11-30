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
