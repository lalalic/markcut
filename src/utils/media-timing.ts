import {toPlaybackRate} from './index';

/** Map a local presentation interval to Remotion's frame-relative trim API.
 * Explicit video rate is authoritative. Legacy implicit video rate remains
 * capped at 1; an absent source end means a normal-rate clip, not a source
 * offset derived from its presentation position. */
export function mediaTiming(stream: {start?:number;end?:number;duration?:number;startFrom?:number;endAt?:number;playbackRate?:number}, fps:number, kind:'video'|'audio') {
  const start=stream.start??0;
  const length=(stream.end??start+(stream.duration??1))-start;
  const sourceStart=stream.startFrom??0;
  const inferred=stream.endAt===undefined?1:toPlaybackRate((stream.endAt-sourceStart)/length);
  const playbackRate=stream.playbackRate??(kind==='video'?Math.min(1,inferred):inferred);
  if(!Number.isFinite(playbackRate)||playbackRate<.0625||playbackRate>16)throw Error('Unsupported media playbackRate: '+playbackRate);
  const sourceEnd=stream.endAt??sourceStart+length*playbackRate;
  const startFrom=Math.round(sourceStart*fps);
  return {playbackRate,startFrom,endAt:startFrom+Math.max(1,Math.round((sourceEnd-sourceStart)*fps/playbackRate))};
}
