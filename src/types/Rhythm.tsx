/** Beat slots are authored in source-relative presentation seconds, not inferred during render. */
import * as React from "react";
import { Sequence, Audio as RemotionAudio, useRemotionEnvironment, useVideoConfig, staticFile } from "remotion";
import { useFrameEvents } from "../context/index";
import type { Rhythm, Stream } from "../schema/index";
import { FolderLeaf } from "./Folder";

export function RhythmLeaf({ stream }: { stream: Rhythm }) {
  const { fps } = useVideoConfig();
  const environment = useRemotionEnvironment();
  const start = stream.start ?? 0;
  const end = stream.end ?? start + (stream.duration ?? 1);
  const totalDur = stream.durationInSeconds ?? end;
  useFrameEvents(stream.on, Math.max(1, Math.floor(totalDur * fps)));
  const frames = Math.max(1, Math.round((end-start)*fps));
  const volume = stream.volume ?? 1;
  const src = stream.src && (/^(https?:|data:|blob:|file:|\/)/.test(stream.src) ? stream.src : staticFile(stream.src));
  return (
    <Sequence name={stream.id ?? "rhythm"} durationInFrames={frames} from={Math.round(start*fps)} layout="none">
      {src && !environment.isStudio && volume > 0 && <RemotionAudio src={src} volume={volume} loop showInTimeline={false}/>}
      {(stream.children as Stream[]).map((child,i) => {
        const from=Math.round((child.start ?? 0)*fps);
        const to=Math.min(frames,Math.round((child.end ?? end-start)*fps));
        if(to<=from || child.visible===false)return null;
        const length=to-from;
        // One outer frame-exact slot; local child starts at zero. A tiny
        // epsilon prevents float floor from dropping the last frame.
        const duration=(length+1e-7)/fps;
        const local={...child,start:0,end:duration,durationInSeconds:duration,isBackground:false};
        return <Sequence key={child.id ?? i} from={from} durationInFrames={length} layout="none">
          <FolderLeaf stream={{type:"folder",id:undefined,visible:true,isSeries:false,durationInSeconds:duration,children:[local]} as any}/>
        </Sequence>;
      })}
    </Sequence>
  );
}
