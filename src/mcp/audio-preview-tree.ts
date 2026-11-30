import {mediaTiming} from '../utils/media-timing';
import {gainAt,type Gain} from '../utils/gain';
import {getDurationInSeconds} from '../utils/index';

export type PreviewAudioPlan={
 fps:number; totalFrames:number; loopFrames:number; startFrame:number;
 endFrame:number; trimFrame:number; volume:number; envelope?:Gain;
};

// Only direct root background audio has the unambiguous FolderLeaf Loop
// clock. Leave nested/retimed/event-bearing audio owned by Remotion, never
// flatten a scene's local time or approximate pitch-preserving retiming.
export function previewAudioPlan(root:any,audio:any):PreviewAudioPlan {
 const fps=root.fps??30,start=audio.start??0,end=audio.end??start+(audio.duration??0);
 if(!Number.isFinite(fps)||fps<=0||!Number.isFinite(start)||start<0||!Number.isFinite(end)||end<=start)throw Error('invalid background timing');
 if(audio.endAt!==undefined&&audio.endAt<=(audio.startFrom??0))throw Error('invalid background source window');
 if(audio.on||audio.foreground||audio.children?.length)throw Error('background events or foreground semantics require Remotion');
 const timing=mediaTiming(audio,fps,'audio');
 if(timing.playbackRate!==1)throw Error('source retiming requires Remotion');
 if(timing.startFrom<0||!Number.isFinite(timing.startFrom)||!Number.isFinite(timing.endAt))throw Error('invalid background trim');
 if(audio.gain!==undefined)throw Error('authored gain requires Remotion');
 const volume=audio.volume??1;
 if(!Number.isFinite(volume)||volume<0||volume>1)throw Error('unsupported background volume');
 // Match AudioLeaf Sequence and FolderLeaf Loop, including frame rounding.
 const startFrame=Math.floor(start*fps),loopFrames=Math.max(1,Math.floor(end*fps));
 const endFrame=Math.min(loopFrames,startFrame+Math.max(1,Math.floor((end-start)*fps)),startFrame+timing.endAt-timing.startFrom);
 const duration=getDurationInSeconds(structuredClone(root),true);
 if(!Number.isFinite(duration)||duration<=0||endFrame<=startFrame)throw Error('background has no supported presentation interval');
 const totalFrames=Math.max(1,Math.ceil(duration*fps));
 return {fps,totalFrames,loopFrames,startFrame,endFrame,trimFrame:timing.startFrom,volume,envelope:audio.gain};
}

function hasAuthoredGain(node:any):boolean {
 return Boolean(node && ((node.type==='audio'||node.type==='video') && node.gain!==undefined ||
   Array.isArray(node.children)&&node.children.some(hasAuthoredGain)));
}
export function extractRemotePreviewAudio(root:any):{audio:any;plan:PreviewAudioPlan|null;playbackRoot:any;diagnostic:string} {
 let audio:any=null,plan:PreviewAudioPlan|null=null,diagnostic='';
 if(hasAuthoredGain(root))return {audio,plan,playbackRoot:root,diagnostic};
 if(root?.type!=='root'||root.visible===false||!Array.isArray(root.children))return {audio,plan,playbackRoot:root,diagnostic};
 const children=root.children.filter((node:any)=>{
  if(audio||node?.type!=='audio'||node.visible===false||!node.isBackground||!String(node.src).startsWith('https://'))return true;
  try{plan=previewAudioPlan(root,node);audio=node;return false;}
  catch(e){diagnostic='HTTPS background retained in Remotion: '+(e as Error).message;return true;}
 });
 return {audio,plan,playbackRoot:{...root,children},diagnostic};
}

// Return the next audible slice on the root presentation clock. Each loop
// begins with the original delay; clip-local gain and trim restart per loop.
export function nextPreviewAudioSlice(plan:PreviewAudioPlan,frame:number,bufferDuration:number) {
 const {fps,totalFrames,loopFrames,startFrame,endFrame,trimFrame}=plan;
 const availableFrames=Math.max(0,Math.floor(bufferDuration*fps+1e-6)-trimFrame);
 const audibleEnd=Math.min(endFrame,startFrame+availableFrames);
 if(audibleEnd<=startFrame||frame>=totalFrames)return null;
 let cycle=Math.floor(Math.max(0,frame)/loopFrames)*loopFrames;
 if(frame>=cycle+audibleEnd)cycle+=loopFrames;
 const from=Math.max(frame,cycle+startFrame),to=Math.min(totalFrames,cycle+audibleEnd);
 if(from>=to)return null;
 const localFrame=from-cycle-startFrame;
 return {from,to,localFrame,offset:(trimFrame+localFrame)/fps};
}

// Slice positions are presentation frames; the AudioContext clock is wall
// seconds. Convert lateness exactly once, at the player rate. Authored source
// retiming is excluded by previewAudioPlan, so media seconds equal presentation
// seconds. Keep the original end deadline even when a scheduling tick is late.
export function schedulePreviewAudioSlice(
 plan:PreviewAudioPlan,slice:NonNullable<ReturnType<typeof nextPreviewAudioSlice>>,
 anchorFrame:number,anchorTime:number,now:number,rate:number,
){
 const when=anchorTime+(slice.from-anchorFrame)/(plan.fps*rate);
 const at=Math.max(now,when);
 const skippedSourceSeconds=(at-when)*rate;
 const sourceDuration=(slice.to-slice.from)/plan.fps-skippedSourceSeconds;
 if(sourceDuration<=1e-9)return null;
 return {
  at,sourceOffset:slice.offset+skippedSourceSeconds,sourceDuration,
  localFrame:slice.localFrame+skippedSourceSeconds*plan.fps,
  localEndFrame:slice.localFrame+slice.to-slice.from,
  stopTime:anchorTime+(slice.to-anchorFrame)/(plan.fps*rate),
 };
}

export function previewEnvelopeAt(plan:PreviewAudioPlan,localFrame:number){
 return plan.volume*(plan.envelope?gainAt(plan.envelope,localFrame/plan.fps):1);
}

// Suppress only identified generated narration, not arbitrary non-background
// sounds. Resolution deletes script text but retains speaker, and generated
// narration paths use the tts directory.
export function isRecordedNarration(node:any):boolean {
 if(node?.type!=='audio'||node.isBackground)return false;
 if(node.isNarration===true)return true;
 const label=String(node.role||node.kind||node.name||node.id||'').toLowerCase();
 const src=String(node.src||'');
 return Boolean(node.speaker) || /^(narration|voiceover|tts)(?:[-_ ]|$)/.test(label)
  || /(?:^|[/\\])tts[/\\]/i.test(src);
}

// Browser speech is an intentional substitute, not an audio layer that
// should automatically be added to an already mixed or crafted soundtrack.
// Preserve the old default for identifiable standalone narration and silent
// caption-only documents; otherwise play the authored mix by default.
export function defaultBrowserSpeechPreview(root:any):boolean {
 if(!root?.subtitle?.src)return false;
 let envelope=false,standalone=false,unclassified=false;
 function visit(node:any){
  if(!node||node.visible===false)return;
  if(node.type==='audio'||node.type==='video'){
   if(node.gain!==undefined)envelope=true;
   if(node.src&&(node.volume??1)>0){
    if(isRecordedNarration(node))standalone=true;
    else unclassified=true;
   }
  }
  for(const child of node.children??[])visit(child);
 }
 visit(root);
 return !envelope&&(standalone||!unclassified);
}

export function withoutRecordedNarration(root:any):any {
 if(!root||typeof root!=='object')return root;
 if(isRecordedNarration(root))return {...root,src:undefined,volume:0};
 return {...root,...(Array.isArray(root.children)?{children:root.children.map(withoutRecordedNarration).filter(Boolean)}:{}),
  ...(root.type==='root'?{subtitle:undefined}:{})};
}

export const NARRATION_DUCK_FACTOR=0.28;
export function previewBgmGain(playerVolume:number,trackVolume:number,muted:boolean,narrationSpeaking:boolean,authoredEnvelope=false){
 return muted?0:Math.max(0,playerVolume)*Math.max(0,trackVolume)*(narrationSpeaking&&!authoredEnvelope?NARRATION_DUCK_FACTOR:1);
}
