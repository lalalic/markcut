import {describe,expect,it} from 'vitest';
import {gainAt,streamVolume,validGain} from '../src/utils/gain';
import {audio,video} from '../src/schema';
import {compileDescriptiveRoot} from '../src/descriptive/compiler';
import {parseMarkdownDescriptive} from '../src/descriptive/markdown';
import {extractRemotePreviewAudio} from '../src/mcp/audio-preview-tree';
import {audioOccurrences} from '../src/inspect/audio.mjs';

describe('sound gain authoring',()=>{
 it('defaults to legacy volume, multiplies scalar and interpolates clip-local seconds',()=>{
  expect(streamVolume(.5,undefined,30)).toBe(.5);
  expect(streamVolume(.5,2,30)).toBe(1);
  const curve:[[number,number],[number,number]]=[[.5,0],[1.5,2]];
  expect(gainAt(curve,0)).toBe(0);expect(gainAt(curve,1)).toBe(1);expect(gainAt(curve,2)).toBe(2);
  const volume=streamVolume(.5,curve,30);
  expect(typeof volume==='function'&&volume(30)).toBe(.5);
 });
 it('rejects malformed, negative, non-finite or non-increasing gain',()=>{
  for(const x of [-1,5,Infinity,[],[[1,1],[1,0]],[[0,-1]],[[1,1],[0,1]],[[0,1,2]],'1']){
   expect(validGain(x)).toBe(false);expect(audio.safeParse({type:'audio',gain:x}).success).toBe(false);
  }
  expect(video.parse({gain:[[0,0],[1,4]]}).gain).toEqual([[0,0],[1,4]]);
 });
 it('Markdown compiles video/audio gain without changing source time or default volume',()=>{
  const m='# video\nfps:30 layout:series\n- audio id:bed src:bed.wav isBackground:true gain:[[0,2],[1,0.4]]\n## A\nlayout:parallel\n- video id:clip src:a.mov startFrom:2 endAt:4 duration:2 gain:1.5\n';
  const root=compileDescriptiveRoot(parseMarkdownDescriptive(m));
  const bed=root.children[0] as any;const scene=root.children[1] as any;
  expect(bed.gain).toEqual([[0,2],[1,.4]]);expect(scene.children[0].gain).toBe(1.5);expect(scene.children[0].startFrom).toBe(2);
  expect(()=>compileDescriptiveRoot(parseMarkdownDescriptive(m.replace('gain:1.5','gain:-1')))).toThrow(/Invalid gain/);
 });
 it('authored gain keeps remote BGM and all other sounds in one graph',()=>{
  const root={type:'root',children:[{type:'audio',src:'https://example.com/b.wav',isBackground:true},{type:'scene',children:[{type:'video',gain:1.5}]}]};
  expect(extractRemotePreviewAudio(root)).toEqual({audio:null,plan:null,playbackRoot:root,diagnostic:""});
 });
 it('maps series, parallel delay, background loops, and overlapping transition frames',()=>{
  const root={type:'root',fps:30,isSeries:true,transition:'fade',transitionTime:.5,children:[
   {id:'bed',type:'audio',isBackground:true,src:'bed.wav',start:0,end:1},
   {id:'a',type:'scene',children:[{id:'v',type:'video',src:'a.mov',start:0,end:2,startFrom:3,endAt:5}]},
   {id:'b',type:'scene',children:[{id:'sfx',type:'audio',src:'fx.wav',start:.5,end:2}]}
  ]};
  const {total,clips}=audioOccurrences(root);
  expect(total).toBe(105);
  expect(clips.filter((c:any)=>c.id==='bed').map((c:any)=>[c.startFrame,c.endFrame])).toEqual([[0,30],[30,60],[60,90],[90,105]]);
  expect(clips.find((c:any)=>c.id==='v')).toMatchObject({startFrame:0,endFrame:60,sourceStart:3});
  expect(clips.find((c:any)=>c.id==='sfx')).toMatchObject({startFrame:60,endFrame:105});
 });
});

it('inspects a visual rhythm without duplicating the root music or losing child audio',()=>{
 const root=compileDescriptiveRoot(parseMarkdownDescriptive('# video\nfps:30 layout:series\n- audio id:bed src:bed.wav isBackground:true duration:3\n## Hook\nlayout:parallel\n- rhythm id:hook spots:[0,0.5] duration:1.3\n  - image src:a.png\n  - audio id:accent src:fx.wav\n## Body\nlayout:parallel\n- image src:b.png duration:1\n'));
 const diagnostics:any[]=[];
 const {total,clips}=audioOccurrences(root,diagnostics);
 expect(total).toBe(69);
 expect(clips.filter((c:any)=>c.id==='bed')).toHaveLength(1);
 expect(clips.find((c:any)=>c.id==='accent')).toMatchObject({startFrame:15,endFrame:39});
 expect(diagnostics).toEqual([]);
});
