import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..');
const cli=join(root,'bin/markcut');
function records(stderr:string) {
 return stderr.split(/\r?\n/).flatMap(line=>{try{const r=JSON.parse(line);return r.type==='progress'?[r]:[]}catch{return []}});
}
it('streams compile and resolve progress without changing compiled artifacts or default output',()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-progress-'));
 try{
  const md=join(dir,'video.md');
  writeFileSync(md,'# video\nseed:42 width:640 height:480 fps:30 layout:series\n\n## scene\nduration:1\n');
  const run=(cmd:string,output:string,flags:string[])=>spawnSync(process.execPath,[cli,cmd,md,'--output',output,...flags],{encoding:'utf8',timeout:20000});
  const a=run('compile',join(dir,'a.json'),[]);
  const b=run('compile',join(dir,'b.json'),['--log','jsonl']);
  expect(a.status,a.stderr).toBe(0);expect(b.status,b.stderr).toBe(0);
  expect(records(a.stderr)).toEqual([]);
  expect(records(b.stderr).map(x=>x.phase)).toEqual(['parse','compile','compile']);
  const withoutGeneratedIds=(value:unknown)=>JSON.parse(JSON.stringify(value,(key,val)=>key==='id'?undefined:val));
  expect(withoutGeneratedIds(JSON.parse(readFileSync(join(dir,'a.json'),'utf8')))).toEqual(withoutGeneratedIds(JSON.parse(readFileSync(join(dir,'b.json'),'utf8'))));
  const r=run('resolve',join(dir,'resolved.json'),['--compile','--log','jsonl']);
  expect(r.status,r.stderr).toBe(0);
  expect(records(r.stderr).map(x=>x.phase)).toEqual(expect.arrayContaining(['parse','includes','media','duration','compile','route','resolve']));
  expect(run('compile',join(dir,'bad.json'),['--log','invalid']).status).not.toBe(0);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
it('streams actual normalization progress without changing Vision stdout JSON',()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-progress-vision-'));
 try{
  const media=join(dir,'media');mkdirSync(media);
  const generated=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=640x480:d=0.5','-c:v','libx264','-y',join(media,'clip.mp4')],{encoding:'utf8'});
  expect(generated.status,generated.stderr).toBe(0);
  const result=spawnSync(process.execPath,[cli,'vision',media,'--normalize-only','--log','jsonl'],{encoding:'utf8',timeout:20000});
  expect(result.status,result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).status).toBe('PASS');
  expect(records(result.stderr)).toEqual(expect.arrayContaining([
    expect.objectContaining({phase:'metadata'}),
    expect.objectContaining({phase:'normalize',completed:1,total:1}),
  ]));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
