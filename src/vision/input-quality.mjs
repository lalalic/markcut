// Quality controls input resolution, never the source timeline or output canvas.
const presets=Object.freeze({
  low:{image:384,video:360,spatial:384},
  medium:{image:640,video:720,spatial:640},
  high:{image:1080,video:1080,spatial:1080},
  original:{image:null,video:null,spatial:null},
});
function legacyDimension(value,fallback){
  if(value===undefined||value==='')return fallback;
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<2||n>16384)throw Error('Invalid legacy Vision max dimension');
  return n;
}
export function inputQuality(name,env=process.env){
  if(name!==undefined&&(typeof name!=="string"||!Object.hasOwn(presets,name)))throw Error('--input-quality requires low, medium, high or original');
  const selected=name??'low',dimensions={...presets[selected]};
  // Preserve legacy explicit environment overrides only without a preset flag.
  if(name===undefined){
    dimensions.image=legacyDimension(env.MARKCUT_MAX_IMAGE_DIMENSION,dimensions.image);
    dimensions.video=legacyDimension(env.MARKCUT_MAX_VIDEO_DIMENSION,dimensions.video);
  }
  return {name:selected,...dimensions};
}
export function scaleFilter(dimension){
  return dimension===null?'null':"scale='min("+dimension+",iw)':'min("+dimension+",ih)':force_original_aspect_ratio=decrease";
}
export function qualityCacheKey(quality){return JSON.stringify(quality)}

export const videoCrf=quality=>({low:28,medium:23,high:18,original:18})[quality.name];
export const imageQ=quality=>({low:3,medium:2,high:2,original:1})[quality.name];

// A legacy numeric override is not evidence of the named preset.
export function qualityReceipt(quality,kind){return quality[kind]===presets[quality.name][kind]?quality.name:null;}
