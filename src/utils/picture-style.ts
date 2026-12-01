import {validateAuthoredMask,type PictureMask} from "./picture-mask";
/** Explicit visual-leaf controls. Creative values come from the author only. */
export const blendModes = ["normal","multiply","screen","overlay","darken","lighten","soft-light","hard-light"] as const;
export type BlendMode = typeof blendModes[number];
export interface PictureStyle {
  filter?: string;
  blendMode?: BlendMode;
  opacity?: number;
  mask?: PictureMask;
}
export function validPictureFilter(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const text=value.trim();
  if(text==="none")return true;
  const token=/(brightness|contrast|saturate|grayscale|sepia|invert)\(\s*((?:\d+(?:\.\d+)?|\.\d+))(%?)\s*\)/gy;
  let i=0;
  while(i<text.length){
    token.lastIndex=i;
    const m=token.exec(text);if(!m)return false;
    const v=Number(m[2])/(m[3]?100:1);
    if(!Number.isFinite(v)||v<0||v>(["brightness","contrast","saturate"].includes(m[1]!)?4:1))return false;
    i=token.lastIndex;
    if(i<text.length&&!/\s/.test(text[i]!))return false;
    while(i<text.length&&/\s/.test(text[i]!))i++;
  }
  return i>0;
}
export function validatePictureStyle(p:PictureStyle) {
  if(p.mask!==undefined)validateAuthoredMask(p.mask);
  if(p.filter!==undefined&&!validPictureFilter(p.filter))throw Error("Invalid picture filter: use bounded brightness/contrast/saturate/grayscale/sepia/invert CSS functions");
  if(p.blendMode!==undefined&&!blendModes.includes(p.blendMode))throw Error("Invalid picture blendMode");
  if(p.opacity!==undefined&&(typeof p.opacity!=="number"||!Number.isFinite(p.opacity)||p.opacity<0||p.opacity>1))throw Error("Invalid picture opacity: expected 0–1");
}
