import {describe,expect,it} from 'vitest';
import {extractRemotePreviewAudio,isRecordedNarration,previewBgmGain,withoutRecordedNarration} from '../src/mcp/audio-preview-tree';

const remote='https://my.neo.qili2.com/files/_neoy/markcut/generated/test/audio.mp3';
const soundtrack={type:'audio',src:remote,isBackground:true,volume:0.95,start:0,end:5};
const narration={type:'audio',src:'assets/tts/voice-001.mp3',foreground:true,end:3};
const silentNarration={...narration,src:undefined,volume:0};
const ambient={type:'audio',src:'assets/stream.mp3',foreground:true};
const publishedNarration={type:'audio',src:'https://my.neo.qili2.com/files/generated/run/file-3.mp3',isNarration:true};
const fx={type:'audio',src:'https://my.neo.qili2.com/files/fx/swoosh.mp3',name:'transition'};
const video={type:'video',src:'https://my.neo.qili2.com/files/environment.mp4',volume:1};
const scene={type:'scene',name:'Opening',children:[{type:'image',src:'image.jpg',end:5},narration,ambient,fx,video]};
const root={type:'root',fps:30,subtitle:{src:'captions.vtt'},children:[soundtrack,scene]};

describe('MCP Web Audio preview source preservation and narration mixing',()=>{
 it('captures remote background music before returning the visual tree',()=>{
  const {audio,playbackRoot}=extractRemotePreviewAudio(root);
  expect(audio).toBe(soundtrack);
  expect(playbackRoot.children.map((node:{type:string})=>node.type)).toEqual(['scene']);
  expect(playbackRoot.children[0].children).toEqual(scene.children);
  expect(root.children[0]).toBe(soundtrack);
 });
 it('Browser TTS silences only identified narration without changing timeline, retaining BGM, ambient audio, SFX, video sound',()=>{
  const processed=withoutRecordedNarration(root);
  expect(processed.children[0]).toEqual(soundtrack);
  expect(processed.children[1].children).toEqual([scene.children[0],silentNarration,ambient,fx,video]);
  expect(processed.subtitle).toBeUndefined();
  expect(root.subtitle.src).toBe('captions.vtt');
 });
 it('retains local BGM and other remote audio when extracting the music bed',()=>{
  const local={type:'audio',src:'assets/music.mp3',isBackground:true};
  const extra={type:'audio',src:'https://my.neo.qili2.com/files/second-bed.mp3',isBackground:true};
  const {audio,playbackRoot}=extractRemotePreviewAudio({...root,children:[local,soundtrack,extra,scene]});
  expect(audio).toBe(soundtrack);
  expect(withoutRecordedNarration(playbackRoot).children).toEqual([local,extra,{...scene,children:[scene.children[0],silentNarration,ambient,fx,video]}]);
 });
 it('identifies synthetic speech without treating environment or sound effects as narration',()=>{
  expect(isRecordedNarration(narration)).toBe(true);
  expect(isRecordedNarration(publishedNarration)).toBe(true);
  expect(withoutRecordedNarration({type:'root',children:[publishedNarration,ambient]}).children).toEqual([{...publishedNarration,src:undefined,volume:0},ambient]);
  expect(isRecordedNarration({type:'audio',speaker:'Ray'})).toBe(true);
  expect(isRecordedNarration({type:'audio',role:'narration'})).toBe(true);
  expect(isRecordedNarration(ambient)).toBe(false);
  expect(isRecordedNarration(fx)).toBe(false);
  expect(isRecordedNarration(soundtrack)).toBe(false);
 });
 it('ducks the BGM during synthesized speech and restores its gain afterward',()=>{
  expect(previewBgmGain(1,0.95,false,false)).toBeCloseTo(0.95);
  expect(previewBgmGain(1,0.95,false,true)).toBeCloseTo(0.266);
  expect(previewBgmGain(0.5,0.95,false,true)).toBeCloseTo(0.133);
  expect(previewBgmGain(1,0.95,true,true)).toBe(0);
  expect(previewBgmGain(1,0.95,false,false)).toBeCloseTo(0.95);
 });
 it('does not create an external audio source when there is no remote BGM',()=>{
  const {audio,playbackRoot}=extractRemotePreviewAudio({type:'root',children:[scene]});
  expect(audio).toBeNull();
  expect(playbackRoot.children[0].children).toEqual(scene.children);
 });
});

import {previewAudioPlan,nextPreviewAudioSlice,schedulePreviewAudioSlice,previewEnvelopeAt,defaultBrowserSpeechPreview} from '../src/mcp/audio-preview-tree';
describe('HTTPS background craft playback plan',()=>{
 const bed={...soundtrack,start:1,end:4,startFrom:2,endAt:5,volume:.8};
 const visual={type:'video',end:10,src:'movie.mp4'};
 const timeline={type:'root',fps:30,children:[bed,visual]};
 it('preserves delay, trim, loop, final partial cycle and clip-local gain on seek',()=>{
  const {audio,plan,playbackRoot}=extractRemotePreviewAudio(timeline);
  expect(audio).toBe(bed);expect(playbackRoot.children).toEqual([visual]);
  expect(plan).toMatchObject({fps:30,totalFrames:300,loopFrames:120,startFrame:30,endFrame:120,trimFrame:60});
  expect(nextPreviewAudioSlice(plan!,0,8)).toEqual({from:30,to:120,localFrame:0,offset:2});
  expect(nextPreviewAudioSlice(plan!,75,8)).toEqual({from:75,to:120,localFrame:45,offset:3.5});
  expect(nextPreviewAudioSlice(plan!,120,8)).toEqual({from:150,to:240,localFrame:0,offset:2});
  expect(nextPreviewAudioSlice(plan!,240,8)).toEqual({from:270,to:300,localFrame:0,offset:2});
  expect(nextPreviewAudioSlice(plan!,300,8)).toBeNull();
  expect(previewEnvelopeAt(plan!,0)).toBeCloseTo(.8);



 });
 it.each([0.5,1,2])('converts a late wall-clock tick to source time once at %sx',rate=>{
  const plan=previewAudioPlan(timeline,bed);
  const slice=nextPreviewAudioSlice(plan,0,8)!;
  const when=10+1/rate;
  const scheduled=schedulePreviewAudioSlice(plan,slice,0,10,when+.25,rate)!;
  expect(scheduled.at).toBeCloseTo(when+.25);
  expect(scheduled.sourceOffset).toBeCloseTo(2+.25*rate);
  expect(scheduled.sourceDuration).toBeCloseTo(3-.25*rate);
  expect(scheduled.localFrame).toBeCloseTo(.25*rate*30);
  expect(scheduled.localEndFrame).toBe(90);
  expect(scheduled.stopTime).toBeCloseTo(10+4/rate);
  expect(scheduled.at+scheduled.sourceDuration/rate).toBeCloseTo(scheduled.stopTime);
  expect(schedulePreviewAudioSlice(plan,slice,0,10,when-.1,rate)).toMatchObject({sourceOffset:2,sourceDuration:3,localFrame:0});
  expect(schedulePreviewAudioSlice(plan,slice,0,10,10+4/rate,rate)).toBeNull();
 });
 it('does not apply a second synthesized-speech duck to an authored envelope',()=>{
  expect(previewBgmGain(.5,1,false,true,true)).toBe(.5);
  expect(previewBgmGain(.5,1,true,true,true)).toBe(0);
 });
 it('retains nested, invisible, unsupported retimed or event-bearing beds in Remotion',()=>{
  const nested={type:'scene',children:[bed,visual]};
  expect(extractRemotePreviewAudio({...timeline,children:[nested]}).playbackRoot.children).toEqual([nested]);
  for(const unsupported of [{...bed,visible:false},{...bed,endAt:8},{...bed,on:{foo:'bar'}}]){
   const result=extractRemotePreviewAudio({...timeline,children:[unsupported,visual]});
   expect(result.audio).toBeNull();expect(result.playbackRoot.children).toEqual([unsupported,visual]);
   if(unsupported.visible!==false)expect(result.diagnostic).toContain('retained in Remotion');
  }
 });
 it('bounds playback to decoded source instead of leaking into a following cycle',()=>{
  const plan=previewAudioPlan(timeline,bed);
  expect(nextPreviewAudioSlice(plan,0,3)).toEqual({from:30,to:60,localFrame:0,offset:2});
  expect(nextPreviewAudioSlice(plan,60,3)).toEqual({from:150,to:180,localFrame:0,offset:2});
  expect(nextPreviewAudioSlice(plan,0,1)).toBeNull();
 });
});

import {getDurationInSeconds} from '../src/utils/index';
it('silencing recorded narration for Browser TTS preserves series duration and later shot offsets',()=>{
 const input={type:'root',isSeries:true,children:[{type:'audio',src:'assets/tts/voice.wav',end:2},{type:'video',src:'shot.mp4',end:3}]};
 const output=withoutRecordedNarration(input);
 expect(output.children[0]).toMatchObject({type:'audio',end:2,volume:0,src:undefined});
 expect(getDurationInSeconds(output,true)).toBe(getDurationInSeconds(input,true));
 expect(output.children[1].durationInSeconds).toBe(3);
});

it('defaults to authored sound for envelopes or ambiguous premixes and retains explicit speech substitution for legacy standalone voice',()=>{
 const premixed={type:'root',subtitle:{src:'captions.vtt'},children:[soundtrack,{type:'video',src:'shot.mp4',volume:0,end:5}]};
 expect(defaultBrowserSpeechPreview(premixed)).toBe(false);
 expect(defaultBrowserSpeechPreview({...premixed,children:[...premixed.children,narration]})).toBe(true);
 expect(defaultBrowserSpeechPreview({...premixed,children:[{...soundtrack,gain:[[0,1],[5,.5]]},narration]})).toBe(false);
 expect(defaultBrowserSpeechPreview({...premixed,children:[{type:'video',src:'shot.mp4',volume:0,end:5}]})).toBe(true);
 expect(defaultBrowserSpeechPreview({...premixed,subtitle:undefined})).toBe(false);
});
