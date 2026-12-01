import * as React from "react";
import {Img,staticFile,useCurrentFrame,useVideoConfig} from "remotion";
import {maskCSS,type PictureMask as Mask} from "../utils/picture-mask";

// Inside the media Sequence: time is clip-local presentation time, even when
// the source is trimmed/retimed, or the parent series/background is shifted.
function Masked({mask,children}:{mask:Mask;children:React.ReactNode}){
  const frame=useCurrentFrame(),{fps}=useVideoConfig();
  const src=mask.type==="alpha"?(/^(https?:|data:|\/)/.test(mask.src)?mask.src:staticFile(mask.src)):undefined;
  return <>
    {/* Remotion Img waits for asset decoding before offline capture. Keep it
        outside the masked subtree; CSS uses the same decoded URL. */}
    {src&&<Img src={src} style={{position:"absolute",width:1,height:1,opacity:0,pointerEvents:"none"}}/>}
    <div style={{position:"absolute",inset:0,...maskCSS(mask,frame/fps,src)}}>{children}</div>
  </>;
}
export function PictureMask({mask,children}:{mask?:Mask;children:React.ReactNode}){
  return mask?<Masked mask={mask}>{children}</Masked>:<>{children}</>;
}
