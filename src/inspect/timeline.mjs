import {getDurationInSeconds,mediaTiming} from '../player/pipeline.mjs';
const MAX_SECONDS=1800;
/** Mirrors FolderLeaf's frame durations, series overlap, and background repeats. */
export function timelineOccurrences(root,diagnostics=[],mode="audio") {
  const picture=mode==="picture";
  getDurationInSeconds(root);
  const fps=root.fps||30, frames=n=>Math.max(1,Math.floor((n.durationInSeconds??0)*fps));
  if(!Number.isFinite(fps)||fps<=0)throw Error('invalid composition fps');
  const total=Math.max(1,Math.ceil((root.durationInSeconds??0)*fps)),clips=[];
  if(!Number.isFinite(total)||total/fps>MAX_SECONDS)throw Error('inspection exceeds 30-minute composition limit');
  function walk(n,from,limit,scene,path,background=false,muted=false,complex=false){
    if(n.visible===false||from>=limit)return;
    complex=complex||!!n.style||!!n.on||n.type==='effect'||!!n.transition;
    if(n.type==='scene')scene=n.name||n.id;
    if(picture&&n.type==='audio')return;
    if(picture&&['image','video','component','include','map','model3d'].includes(n.type)){
      const start=n.start??0,end=n.end??(start+(n.duration??1));
      const startFrame=from+Math.floor(start*fps),endFrame=Math.min(limit,startFrame+Math.max(1,Math.floor((end-start)*fps)));
      if(endFrame<=startFrame)return;
      const timing=n.type==='video'?mediaTiming(n,fps,'video'):null;
      if(clips.length>=10000)throw Error('inspection exceeds 10000 visual occurrences');
      clips.push({id:n.id??null,path,scene,kind:n.type,src:n.src??null,startFrame,endFrame,
        sourceStart:timing?timing.startFrom/fps:0,rate:timing?.playbackRate??0,
        fit:n.fit??(n.type==='image'?'contain':'fill'),objectPosition:n.objectPosition??[.5,.5],mask:n.mask??null,
        geometry:complex||!!n.mask||(n.opacity!==undefined&&n.opacity!==1)||(n.blendMode&&n.blendMode!=='normal')||!['image','video'].includes(n.type)?'opaque':'simple'});
      return;
    }
    if(n.type==='audio'||n.type==='video'){
      const start=n.start??0,end=n.end??(start+(n.duration??1));
      const activeFrom=from+Math.floor(start*fps), activeEnd=Math.min(limit,activeFrom+Math.max(1,Math.floor((end-start)*fps)));
      if(activeEnd<=activeFrom)return;
      const timing=mediaTiming(n,fps,n.type);
      const sourceStart=timing.startFrom/fps,rate=timing.playbackRate;
      const sourceEnd=sourceStart+(timing.endAt-timing.startFrom)*rate/fps;
      if(clips.length>=10000)throw Error("inspection exceeds 10000 audio occurrences");
      clips.push({id:n.id??null,path,scene,kind:n.type,src:n.src??null,background,mutedByAncestor:muted,
        startFrame:activeFrom,endFrame:activeEnd,sourceStart,sourceEnd,rate,
        volume:n.volume??1,gain:n.gain??1,foreground:n.foreground??false,isNarration:n.isNarration===true});
      return;
    }
    if(n.type==='rhythm'){
      const pos=from+Math.round((n.start??0)*fps),stop=Math.min(limit,pos+Math.round(((n.end??n.durationInSeconds??0)-(n.start??0))*fps));
      if(!picture&&n.src&&n.volume!==0)diagnostics.push({id:n.id,scene,reason:'rhythm-owned looping audio is opaque; prefer independent root music bed'});
      for(const [i,c] of (n.children??[]).entries()){
        const a=pos+Math.round((c.start??0)*fps),b=Math.min(stop,pos+Math.round((c.end??0)*fps));
        if(b>a)walk({...c,start:0,end:(b-a+1e-7)/fps,durationInSeconds:(b-a+1e-7)/fps,isBackground:false},a,b,scene,path+'.'+i,background,muted,complex);
      }
      return;
    }
    if(['component','include','map'].includes(n.type)){
      diagnostics.push({id:n.id,scene,reason:`${n.type} may contain opaque audio; not inspected`});
      return;
    }
    const children=(n.children??[]).filter(c=>c.visible!==false);
    const normal=children.filter(c=>!c.isBackground);
    const transition=n.isSeries&&n.transition&&!normal.every(c=>c.type==='audio')?Math.floor((n.transitionTime??.5)*fps):0;
    if(!picture&&n.isSeries&&n.transition&&normal.every(c=>c.type==='audio'))diagnostics.push({id:n.id,reason:'legacy all-audio transition duration differs from playback; report clipped to actual root duration'});
    for(const [i,c] of children.entries()){
      if(!c.isBackground)continue;
      const d=frames(c);
      for(let p=from;p<limit;p+=d)walk(c,p,Math.min(limit,p+d),scene,path+'.'+i, true,muted,complex);
    }
    let cursor=from;
    for(const c of normal){
      const d=frames(c), pos=n.isSeries?cursor:from;
      walk(c,pos,n.isSeries?Math.min(limit,pos+d):limit,scene,path+'.'+children.indexOf(c),background,muted,complex);
      if(n.isSeries)cursor+=d-transition;
    }
  }
  walk(root,0,total,null,'root',false,false,!!root.stylesheet);
  return {fps,total,clips};
}
