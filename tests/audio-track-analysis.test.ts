import {describe,it,expect} from 'vitest';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {inspectAudio} from '../src/inspect/audio.mjs';
describe('multitrack inspection',()=>{
 it('measures gain-adjusted band energy, loudness and cue-linked competition without changing sources',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'markcut-audio-analysis-'));
  try{
   for(const [name,hz] of [['music',250],['voice',1500]] as const)
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',`sine=frequency=${hz}:sample_rate=16000:duration=4`,'-ac','2',join(dir,name+'.wav')]);
   await writeFile(join(dir,'metadata.json'),JSON.stringify({'voice.wav':{perception:{subtitle:'voice.vtt'}}}));
   await writeFile(join(dir,'voice.vtt'),'WEBVTT\n\n00:00:00.500 --> 00:00:02.500\nVoice cue\n');
   const file=join(dir,'video.md');
   const md='# video\nfps:30 layout:series\n- audio id:music src:music.wav duration:4 isBackground:true gain:0.5\n## Body\nlayout:parallel\n- audio id:voice src:voice.wav duration:4\n';
   await writeFile(file,md);
   const result=await inspectAudio(file,join(dir,'inspect'));
   const x=JSON.parse(await readFile(result.report,'utf8'));
   const music=x.clips.find((c:any)=>c.id==='music'),voice=x.clips.find((c:any)=>c.id==='voice');
   expect(music.sourceMetrics.bandDb['125-500Hz']).toBeGreaterThan(music.sourceMetrics.bandDb['1000-2000Hz']+30);
   expect(voice.sourceMetrics.bandDb['1000-2000Hz']).toBeGreaterThan(voice.sourceMetrics.bandDb['125-500Hz']+30);
   expect(music.effectiveMetrics.rmsDb-music.sourceMetrics.rmsDb).toBeCloseTo(-6.0206,2);
   expect(music.effectiveMetrics.integratedLufs-music.sourceMetrics.integratedLufs).toBeCloseTo(-6,0);
   const overlap=x.trackComparison.find((c:any)=>c.start===1);
   expect(overlap.speechCueActive).toBe(true);
   expect(overlap.backgroundMinusSpeechDb).toBeCloseTo(-6.02,1);
   expect(overlap.backgroundMinusSpeech1to4kHzDb).toBeLessThan(-30);
   expect(x.trackComparison[0].speechCueActive).toBe(false);
   expect(x.trackComparison[0].backgroundMinusSpeechDb).toBeNull();
   expect(x.estimatedMix.metrics.integratedLufs).toBeLessThan(0);
   expect(x.estimatedMix.samplesAboveFullScale).toBe(0);
   expect(await readFile(file,'utf8')).toBe(md);
  }finally{await rm(dir,{recursive:true,force:true});}
 },30000);
});

describe('signal-driven mixing',()=>{
 it('generates a native gain envelope from actual bursts, independent of subtitles, with smooth hold/release and preserved opening/ending',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'markcut-signal-mix-'));
  try{
   execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=250:sample_rate=16000:duration=10','-ac','2',join(dir,'music.wav')]);
   execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','aevalsrc=0.07*sin(2*PI*1200*t)*if(between(t\\,2\\,3)+between(t\\,3.15\\,4)\\,1\\,0):s=16000:d=10','-ac','2',join(dir,'voice.wav')]);
   await writeFile(join(dir,'metadata.json'),JSON.stringify({'voice.wav':{perception:{subtitle:'voice.vtt'}}}));
   await writeFile(join(dir,'voice.vtt'),'WEBVTT\n\n00:00:06.000 --> 00:00:07.000\nWrong cue\n');
   const file=join(dir,'video.md');
   const md='# video\nfps:30 layout:series\n- audio id:music src:music.wav duration:10 isBackground:true gain:[[0,0.8],[1,0.4],[9,0.4],[10,0]]\n## Body\nlayout:parallel\n- audio id:voice src:voice.wav duration:10 isNarration:true\n';
   await writeFile(file,md);
   const options={bedId:'music',controlIds:['voice'],start:1,end:9,baseGain:.4,minGain:.08,thresholdDb:-42,targetDb:-12};
   const first=await inspectAudio(file,join(dir,'before'),options);
   const x=JSON.parse(await readFile(first.report,'utf8'));
   const g=x.signalMix.gain,at=(t:number)=>g.find((p:number[])=>Math.abs(p[0]-t)<1e-6)?.[1];
   expect(g[0]).toEqual([0,.8]);expect(g[1]).toEqual([1,.4]);expect(g.at(-1)).toEqual([10,0]);
   expect(at(2.8)).toBeLessThan(.27);expect(at(3.1)).toBeLessThan(.3);expect(at(7.5)).toBeGreaterThan(.35);
   expect(x.signalMix.evidence.find((e:any)=>e.t===2.8).detected).toBe(true);
   expect(x.signalMix.evidence.find((e:any)=>e.t===6.5).detected).toBe(false);
   expect(x.clips[1].effectiveActivity.length).toBe(200);
   expect(await readFile(file,'utf8')).toBe(md);
   await writeFile(join(dir,'voice.vtt'),'WEBVTT\n\n00:00:00.000 --> 00:00:09.000\nDifferent cue\n');
   const second=await inspectAudio(file,join(dir,'changed'),options);
   const y=JSON.parse(await readFile(second.report,'utf8'));
   expect(y.signalMix.gain).toEqual(g);
   await writeFile(file,md.replace('[[0,0.8],[1,0.4],[9,0.4],[10,0]]',JSON.stringify(g)));
   const mixed=await inspectAudio(file,join(dir,'mixed'));
   const z=JSON.parse(await readFile(mixed.report,'utf8'));
   expect(z.estimatedMix.samplesAboveFullScale).toBe(0);
   expect(z.clips[0].effectiveActivity[56].rmsDb).toBeLessThan(x.clips[0].effectiveActivity[56].rmsDb-3);
   expect(z.clips[0].effectiveActivity[150].rmsDb).toBeCloseTo(x.clips[0].effectiveActivity[150].rmsDb,0);
   await expect(inspectAudio(file,join(dir,'invalid'),{...options,controlIds:['missing']})).rejects.toThrow(/controls/);
  }finally{await rm(dir,{recursive:true,force:true});}
 },30000);
});

it('reports actual foreground level steps at scene audio boundaries even without captions',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'markcut-audio-seam-'));
 try{
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=500:sample_rate=16000:duration=2','-ac','2',join(dir,'a.wav')]);
  await writeFile(join(dir,'video.md'),'# video\nfps:30 layout:series\n## A\nlayout:parallel\n- audio id:a src:a.wav duration:2 volume:1\n## B\nlayout:parallel\n- audio id:b src:a.wav duration:2 volume:0.25\n');
  const result=await inspectAudio(join(dir,'video.md'),join(dir,'inspect'));
  const x=JSON.parse(await readFile(result.report,'utf8'));
  const boundary=x.audioContinuity.boundaries.find((b:any)=>b.time===2);
  expect(boundary.beforeIds).toEqual(['a']);
  expect(boundary.afterIds).toEqual(['b']);
  expect(boundary.changeDb).toBeCloseTo(-12.041,1);
  expect(Number.isFinite(boundary.mixedSampleStepDb)).toBe(true);
 }finally{await rm(dir,{recursive:true,force:true});}
},30000);
