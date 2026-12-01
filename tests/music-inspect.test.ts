import {it as test} from 'vitest';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const cli=resolve(import.meta.dirname,'../bin/markcut');
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
function wav(path, seconds, clicks=false){
 const rate=22050,n=Math.round(rate*seconds),b=Buffer.alloc(44+2*n);
 b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);
 if(clicks)for(let i=0;i<n;i++){const phase=i%(rate/2);if(phase<300)b.writeInt16LE(Math.round(20000*Math.sin(phase*.65)*(1-phase/300)),44+2*i);}
 writeFileSync(path,b);
}
const run=(...args)=>spawnSync(process.execPath,[cli,'inspect',args[0],'--music',...args.slice(1)],{encoding:'utf8',timeout:120000});
function ok(...args){const r=run(...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
test('music profile measures local beats, reuses exact hash, and regenerates stale sidecar',()=>{
 const dir=mkdtempSync(join(tmpdir(),'neo-music-profile-'));try{
  const source=join(dir,'clicks.wav'),out=join(dir,'clicks.profile.json');wav(source,12,true);const digest=hash(source);
  assert.equal(ok(source).status,'CREATED');const p=JSON.parse(readFileSync(out));assert.equal(p.sha256,digest);assert.equal(p.duration_seconds,12);assert.ok(Math.abs(p.estimated_bpm-120)<5,p.estimated_bpm);assert.ok(p.beat_times_seconds.length>=20);assert.equal(p.beat_strengths.length,p.beat_times_seconds.length);assert.ok(p.beat_strengths.every(Number.isFinite));assert.equal(p.analysis.downbeats,'unverified');assert.equal(hash(source),digest);
  const before=hash(out);assert.equal(ok(source).status,'CACHED');assert.equal(hash(out),before);wav(source,11,true);assert.equal(ok(source).status,'CREATED');assert.notEqual(hash(out),before);assert.equal(JSON.parse(readFileSync(out)).sha256,hash(source));
 }finally{rmSync(dir,{recursive:true,force:true});}
},120000);
test('short silence has no invented beats and bounded finite features',()=>{
 const dir=mkdtempSync(join(tmpdir(),'neo-music-silence-'));try{
  const source=join(dir,'silent.wav');wav(source,.08);ok(source);const p=JSON.parse(readFileSync(join(dir,'silent.profile.json')));assert.equal(p.estimated_bpm,null);assert.deepEqual(p.beat_times_seconds,[]);assert.deepEqual(p.beat_strengths,[]);assert.equal(p.analysis.beat_status,'unavailable');assert.equal(p.candidate_sections[0].end,p.duration_seconds);assert.ok(Number.isFinite(p.candidate_sections[0].rms_dbfs));assert.equal(p.energy_windows.length,1);
 }finally{rmSync(dir,{recursive:true,force:true});}
},120000);

test('outdated profiles regenerate instead of being reused',()=>{
 const dir=mkdtempSync(join(tmpdir(),'markcut-legacy-music-'));try{
  const source=join(dir,'source.wav'),out=join(dir,'legacy.json');
  wav(source,4,true);
  const receipt=ok(source,'--output',out);
  const p=JSON.parse(readFileSync(out));p.schema_version=1;delete p.beat_strengths;writeFileSync(out,JSON.stringify(p));
  const before=hash(out);
  assert.equal(ok(source,'--output',out).status,'CREATED');
  assert.notEqual(hash(out),before);assert.equal(JSON.parse(readFileSync(out)).schema_version,2);
  assert.equal(ok(source,'--output',out,'--refresh').status,'CREATED');
  assert.ok(Array.isArray(JSON.parse(readFileSync(out)).beat_strengths));
  assert.equal(hash(source),receipt.sha256);
  assert.notEqual(run(source,'--audio').status,0);
  writeFileSync(out,JSON.stringify({unrelated:true}));assert.notEqual(run(source,'--output',out).status,0);assert.deepEqual(JSON.parse(readFileSync(out)),{unrelated:true});
 }finally{rmSync(dir,{recursive:true,force:true});}
},120000);
