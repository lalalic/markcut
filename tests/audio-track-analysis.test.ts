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
