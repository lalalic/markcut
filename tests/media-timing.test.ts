import {describe,expect,it} from 'vitest';
import {mediaTiming} from '../src/utils/media-timing';
import {compileDescriptiveRoot} from '../src/descriptive/compiler';
import {parseMarkdownDescriptive} from '../src/descriptive/markdown';
import {audioOccurrences} from '../src/inspect/audio.mjs';
const tree=(line:string)=>compileDescriptiveRoot(parseMarkdownDescriptive('# video\nfps:30 layout:parallel\n- '+line+'\n'));
describe('native media timing',()=>{
 it('honors explicit 2x, derives duration and maps the same rate into inspection',()=>{
  const r=tree('video id:fast src:clip.mp4 startFrom:2 endAt:6 playbackRate:2');
  expect(r.durationInSeconds).toBe(2);
  expect(mediaTiming(r.children[0] as any,30,'video')).toEqual({playbackRate:2,startFrom:60,endAt:120});
  expect(audioOccurrences(r).clips[0]).toMatchObject({rate:2,sourceStart:2,sourceEnd:6,startFrame:0,endFrame:60});
 });
 it('does not retime a delayed untrimmed sound effect',()=>{
  expect(mediaTiming({start:2,end:2.4},30,'audio')).toEqual({playbackRate:1,startFrom:0,endAt:12});
 });
 it('honors explicit slow motion and preserves implicit legacy rate',()=>{
  expect(mediaTiming({start:0,end:2,startFrom:1,endAt:2,playbackRate:.5},30,'video')).toEqual({playbackRate:.5,startFrom:30,endAt:90});
  expect(mediaTiming({start:0,end:2,startFrom:2,endAt:6},30,'video').playbackRate).toBe(1);
 });
 it('rejects zero, invalid and inconsistent source intervals',()=>{
  for(const attrs of ['duration:2 playbackRate:0','duration:2 startFrom:2 endAt:3 playbackRate:2','startFrom:-1 endAt:3 playbackRate:2']) expect(()=>tree('video src:clip.mp4 '+attrs)).toThrow();
 });
});
