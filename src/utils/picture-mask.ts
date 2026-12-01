// All coordinates are in the authored layer box after object-fit, before
// ancestor transforms. No segmentation or automatic source-coordinate mapping.
type Pair=[number,number];
type Shape={center:Pair;size:Pair;feather:number};
type Ramp={angle:number;start:number;end:number};
type Key<T>=T&{time:number};
type ShapeMask=Shape&{type:"ellipse"|"rectangle";space:"layer";keyframes?:Key<Shape>[]};
type RampMask=Ramp&{type:"gradient";space:"layer";keyframes?:Key<Ramp>[]};
export type PictureMask=ShapeMask|RampMask|{type:"alpha";space:"layer";src:string};
type GeometricMask=Exclude<PictureMask,{type:"alpha"}>;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const number=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;
const unit=(v:unknown)=>number(v,0,1);
const pair=(v:unknown,positive=false)=>Array.isArray(v)&&v.length===2&&v.every(x=>unit(x)&&(!positive||x>0));
const only=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const shapeKeys=["center","size","feather"],rampKeys=["angle","start","end"];
const shape=(v:Record<string,unknown>)=>pair(v.center)&&pair(v.size,true)&&unit(v.feather);
const ramp=(v:Record<string,unknown>)=>number(v.angle,-360,360)&&unit(v.start)&&unit(v.end)&&Number(v.start)<Number(v.end);
export function validPictureMask(v:unknown):v is PictureMask {
  if(!record(v)||v.space!=="layer")return false;
  if(v.type==="alpha")return only(v,["type","space","src"])&&typeof v.src==="string"&&v.src.length>0;
  const isShape=v.type==="ellipse"||v.type==="rectangle";
  if(!isShape&&v.type!=="gradient")return false;
  const fields=isShape?shapeKeys:rampKeys,valid=isShape?shape:ramp;
  if(!only(v,["type","space","keyframes",...fields])||!valid(v))return false;
  if(v.keyframes===undefined)return true;
  if(!Array.isArray(v.keyframes)||v.keyframes.length>256)return false;
  let previous=-1;
  for(const k of v.keyframes){
    if(!record(k)||!only(k,["time",...fields])||!number(k.time,0,Number.MAX_VALUE)||k.time<=previous||!valid(k))return false;
    previous=k.time;
  }
  return true;
}
export function validateAuthoredMask(value:unknown):PictureMask {
  if(!validPictureMask(value))throw Error("Invalid picture mask: use layer space, bounded geometry/feather and strictly increasing complete keyframes");
  if(value.type==="alpha"&&(!/^(?:\.\/)?[A-Za-z0-9_./-]+\.png$/i.test(value.src)||value.src.startsWith("/")||value.src.split("/").includes("..")))
    throw Error("Alpha mask src requires a local relative PNG path without spaces or traversal");
  return value;
}
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
export function maskAt(mask:GeometricMask,seconds:number):GeometricMask {
  const keys=mask.keyframes??[];
  if(!keys.length)return mask;
  const t=Math.max(0,seconds);
  const first=keys[0]!;
  let a:any={...mask,time:0},b:any=first;
  if(t>=keys.at(-1)!.time)return {...mask,...keys.at(-1)!};
  if(t>=first.time){
    for(let i=1;i<keys.length;i++)if(t<keys[i]!.time){a=keys[i-1];b=keys[i];break;}
  }
  const f=b.time===a.time?1:(t-a.time)/(b.time-a.time);
  if(mask.type==="gradient")return {...mask,angle:mix(a.angle,b.angle,f),start:mix(a.start,b.start,f),end:mix(a.end,b.end,f)};
  return {...mask,center:[mix(a.center[0],b.center[0],f),mix(a.center[1],b.center[1],f)],size:[mix(a.size[0],b.size[0],f),mix(a.size[1],b.size[1],f)],feather:mix(a.feather,b.feather,f)};
}
const pct=(n:number)=>`${Math.round(n*1e6)/1e4}%`;
function axis(center:number,width:number,feather:number,angle:number){
  const half=width/2,lo=center-half,hi=center+half,inner=half*feather;
  // CSS gradients support negative and >100% stops: an off-edge mask
  // retains its authored feather, rather than compressing it at the boundary.
  return `linear-gradient(${angle}deg,transparent ${pct(lo)},black ${pct(lo+inner)},black ${pct(hi-inner)},transparent ${pct(hi)})`;
}
export function maskCSS(mask:PictureMask,seconds:number,alphaUrl?:string){
  const common={maskRepeat:"no-repeat",maskSize:"100% 100%",maskPosition:"center",maskMode:"alpha" as const};
  if(mask.type==="alpha"){
    if(!alphaUrl)throw Error("Missing resolved alpha mask URL");
    return {...common,maskImage:`url(${JSON.stringify(alphaUrl)})`};
  }
  const m=maskAt(mask,seconds);
  if(m.type==="gradient")return {...common,maskImage:`linear-gradient(${m.angle}deg,transparent ${pct(m.start)},black ${pct(m.end)})`};
  if(m.type==="ellipse")return {...common,maskImage:`radial-gradient(ellipse ${pct(m.size[0]/2)} ${pct(m.size[1]/2)} at ${pct(m.center[0])} ${pct(m.center[1])},black ${pct(1-m.feather)},transparent 100%)`};
  return {...common,maskImage:axis(m.center[0],m.size[0],m.feather,90)+", "+axis(m.center[1],m.size[1],m.feather,180),maskComposite:"intersect" as const};
}
