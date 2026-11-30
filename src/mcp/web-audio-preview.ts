import * as React from 'react';
import type {PlayerRef} from '@remotion/player';
import {extractRemotePreviewAudio,nextPreviewAudioSlice,schedulePreviewAudioSlice,previewEnvelopeAt,previewBgmGain} from './audio-preview-tree';

export function useWebAudioPreview(root:any, playerRef:React.RefObject<PlayerRef|null>, browserTts=false) {
 const [error,setError]=React.useState('');
 const ttsEnabled=React.useRef(browserTts);ttsEnabled.current=browserTts;
 const refreshVolume=React.useRef<(()=>void)|null>(null);
 const lastRate=React.useRef<{player:PlayerRef|null;rate:number}>({player:null,rate:1});
 const {audio,plan,playbackRoot,diagnostic}=React.useMemo(()=>extractRemotePreviewAudio(root),[root]);
 React.useEffect(()=>{
  setError('');
  if(!audio||!plan)return;
  let ctx:AudioContext|null=null,buffer:AudioBuffer|null=null,master:GainNode|null=null;
  let disposed=false,waiting=false,rate=1,narrationSpeaking=false,starting=false,generation=0;
  let player:PlayerRef|null=null,anchorFrame=0,anchorTime=0,nextFrame=0;
  const sources=new Map<AudioBufferSourceNode,GainNode>();
  const stop=()=>{
   generation++;starting=false;
   for(const [s,g] of sources){s.onended=null;try{s.stop()}catch{}s.disconnect();g.disconnect();}
   sources.clear();master?.disconnect();master=null;
  };
  const volume=()=>{
   if(!master||!player||!ctx)return;
   master.gain.setValueAtTime(previewBgmGain(player.getVolume(),1,player.isMuted(),ttsEnabled.current&&narrationSpeaking,!!plan.envelope),ctx.currentTime);
  };
  refreshVolume.current=()=>{if(!ttsEnabled.current)narrationSpeaking=false;volume();};
  const fail=(e:unknown)=>{stop();if(!disposed)setError('HTTPS background playback failed: '+String(e));};
  const pump=()=>{
   if(!ctx||!buffer||!master||!player||waiting||!player.isPlaying()||rate<=0)return;
   const frame=player.getCurrentFrame(),now=ctx.currentTime;
   const expected=anchorFrame+(now-anchorTime)*plan.fps*rate;
   // Resync on frame discontinuities, buffering, and clock drift.
   if(Math.abs(frame-expected)>Math.max(3,plan.fps*.12)){stop();void play();return;}
   const horizon=expected+plan.fps*rate*.2;
   while(nextFrame<=horizon){
    const slice=nextPreviewAudioSlice(plan,nextFrame,buffer.duration);
    if(!slice){nextFrame=Infinity;break;}
    const when=anchorTime+(slice.from-anchorFrame)/(plan.fps*rate);
    if(when>now+.2){nextFrame=slice.from;break;}
    const scheduled=schedulePreviewAudioSlice(plan,slice,anchorFrame,anchorTime,now,rate);
    if(!scheduled){nextFrame=slice.to;continue;}
    const {at,localFrame:local,localEndFrame,sourceOffset,sourceDuration,stopTime}=scheduled;
    const s=ctx.createBufferSource(),g=ctx.createGain();
    s.buffer=buffer;s.playbackRate.value=rate;
    // AudioLeaf samples the envelope on clip-local presentation frames.
    // Schedule identical frame steps; constant portions need no events.
    let value=previewEnvelopeAt(plan,Math.floor(local+1e-7));
    g.gain.setValueAtTime(value,at);
    if(plan.envelope)for(let f=Math.floor(local+1e-7)+1;f<localEndFrame;f++){
     const next=previewEnvelopeAt(plan,f);
     if(next!==value){g.gain.setValueAtTime(next,at+(f-local)/(plan.fps*rate));value=next;}
    }
    s.connect(g);g.connect(master);sources.set(s,g);
    s.onended=()=>{sources.delete(s);s.disconnect();g.disconnect();};
    s.start(at,sourceOffset,sourceDuration);
    // Even if setup ran late, never let this source overlap the next loop.
    s.stop(stopTime);
    nextFrame=slice.to;
   }
  };
  const play=async()=>{
   if(disposed||waiting||starting||!player||!player.isPlaying())return;
   if(rate<=0){fail('reverse playback is not supported by Web Audio background');return;}
   if(master){pump();return;}
   const ticket=++generation;starting=true;
   try{
    ctx??=new AudioContext();await ctx.resume();
    if(ticket!==generation||disposed)return;
    starting=false;
    if(!buffer||!player||waiting||!player.isPlaying())return;
    if(plan.trimFrame/plan.fps>=buffer.duration)throw Error('background trim starts outside decoded media');
    master=ctx.createGain();master.connect(ctx.destination);volume();
    anchorFrame=player.getCurrentFrame();anchorTime=ctx.currentTime;nextFrame=anchorFrame;
    setError(rate===1?'':'HTTPS background preview speed changes pitch; use 1× for renderer fidelity.');pump();
   }catch(e){if(ticket===generation)fail(e);}
  };
  const pause=()=>stop();
  const seek=()=>{stop();if(player?.isPlaying()&&!waiting)void play();};
  const frame=()=>{try{if(master)pump();else if(buffer&&player?.isPlaying()&&!waiting&&!starting&&rate>0)void play();}catch(e){fail(e);}};
  const onWaiting=()=>{waiting=true;stop();};
  const onResume=()=>{waiting=false;void play();};
  const onRate=(e:{detail:{playbackRate:number}})=>{rate=e.detail.playbackRate;lastRate.current={player,rate};seek();};
  const onNarration=(e:Event)=>{narrationSpeaking=Boolean((e as CustomEvent<{active:boolean}>).detail?.active);volume();};
  window.addEventListener('markcut:tts-speaking',onNarration);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  fetch(audio.src,{mode:'cors',signal:controller.signal})
   .then(response=>{if(!response.ok)throw Error('HTTP '+response.status);return response.arrayBuffer();})
   .then(bytes=>{if(disposed)return null;ctx??=new AudioContext();return ctx.decodeAudioData(bytes);})
   .then(b=>{if(disposed||!b)return;buffer=b;if(player?.isPlaying())void play();})
   .catch(e=>{if(!disposed)fail(e);})
   .finally(()=>clearTimeout(timeout));
  const listeners={play,pause,ended:pause,seeked:seek,volumechange:volume,mutechange:volume,frameupdate:frame,waiting:onWaiting,resume:onResume,ratechange:onRate,error:pause};
  const events=Object.keys(listeners) as (keyof typeof listeners)[];
  const detach=()=>{if(player)for(const event of events)player.removeEventListener(event,listeners[event] as any);};
  const attach=()=>{
   const p=playerRef.current;if(p===player)return;
   detach();stop();player=p;waiting=false;rate=lastRate.current.player===p?lastRate.current.rate:1;lastRate.current={player:p,rate};
   if(!p)return;
   p.addEventListener('play',play);
   for(const event of events)if(event!=='play')p.addEventListener(event,listeners[event] as any);
   if(p.isPlaying())void play();
  };
  attach();const poll=setInterval(attach,100);
  return()=>{disposed=true;refreshVolume.current=null;controller.abort();clearTimeout(timeout);clearInterval(poll);detach();stop();window.removeEventListener('markcut:tts-speaking',onNarration);if(ctx)void ctx.close();};
 },[audio,plan,playerRef]);
 React.useEffect(()=>{refreshVolume.current?.();},[browserTts]);
 return {playbackRoot,error:error||diagnostic};
}
