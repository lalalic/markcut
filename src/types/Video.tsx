import { mediaTiming } from "../utils/media-timing";
import {streamVolume} from "../utils/gain";
import * as React from "react";
import { Sequence, OffthreadVideo, Video as Html5Video, useRemotionEnvironment, useVideoConfig, staticFile } from "remotion";

function resolveVideoSrc(src: string): string {
  if (/^(https?:|data:|blob:|file:|\/)/.test(src)) return src;
  return staticFile(src);
}
import { ComposeContext, AudioContext, useFrameEvents } from "../context/index";
import { cssJS } from "../utils/index";
import type { Video } from "../schema/index";
import { PictureMask } from "./PictureMask";
import { FrameSyncStyle } from "./FrameSyncStyle";

export function VideoLeaf({ stream }: { stream: Video }) {
  const { fps } = useVideoConfig();
  const { isPlayer } = useRemotionEnvironment();
  // The player uses HTML5 media; offline rendering retains OffthreadVideo.
  const Media = isPlayer ? Html5Video : OffthreadVideo;
  const audio = React.useContext(AudioContext);
  const start = stream.start ?? 0;
  const end = stream.end ?? start + (stream.duration ?? 1);
  const totalDur = stream.durationInSeconds ?? end;
  useFrameEvents(stream.on, Math.max(1, Math.floor(totalDur * fps)));
  if (!stream.src) return null;
  const resolvedSrc = resolveVideoSrc(stream.src);

  const {startFrom,endAt,playbackRate} = mediaTiming(stream,fps,"video");
  const volume = stream.volume ?? 1;
  const effectiveVolume = streamVolume(volume, stream.gain, fps);
  const streamStyle = cssJS(stream.style);
  const hasAnimation = "animation" in streamStyle;
  const framing: React.CSSProperties = {
    ...(stream.fit ? {objectFit:stream.fit} : {}),
    ...(stream.filter ? {filter:stream.filter} : {}),
    ...(stream.objectPosition ? {objectPosition:stream.objectPosition.map(v => `${v*100}%`).join(" ")} : {}),
  };
  return (
    <Sequence
      durationInFrames={Math.max(1, Math.floor(fps * (end - start)))}
      from={Math.floor(fps * start)}
      layout="none"
      showInTimeline={false}
    >
      <PictureMask mask={stream.mask}>
      {hasAnimation ? (
        <FrameSyncStyle style={streamStyle}>
          <Media
            src={resolvedSrc}
            startFrom={startFrom}
            endAt={endAt}
            muted={volume === 0 || !!audio?.foreground}
            volume={effectiveVolume}
            {...(isPlayer && stream.gain !== undefined ? {useWebAudioApi:true,crossOrigin:"anonymous" as const} : {})}
            playbackRate={playbackRate}
            pauseWhenBuffering={isPlayer}
            showInTimeline={false}
            style={{ width: "100%", height: "100%", ...framing }}
          />
        </FrameSyncStyle>
      ) : (
        <Media
          src={resolvedSrc}
          startFrom={startFrom}
          endAt={endAt}
          muted={volume === 0 || !!audio?.foreground}
          volume={effectiveVolume}
            {...(isPlayer && stream.gain !== undefined ? {useWebAudioApi:true,crossOrigin:"anonymous" as const} : {})}
          playbackRate={playbackRate}
          pauseWhenBuffering={isPlayer}
          showInTimeline={false}
          style={{ width: "100%", height: "100%", ...framing, ...streamStyle }}
        />
      )}
      </PictureMask>
    </Sequence>
  );
}
