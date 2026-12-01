import {describe,it,expect} from 'vitest';
import {maskAt,maskCSS,validateAuthoredMask,validPictureMask} from '../src/utils/picture-mask';
import {parseMarkdownDescriptive,compileDescriptiveRoot} from '../src/player/pipeline.mjs';
import {timelineOccurrences} from '../src/inspect/timeline.mjs';
import {collectTreeAssets,validateAssetsRelative,validateLocalAssetsExist} from '../src/render/validate-assets.mjs';
import {mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const ellipse={type:'ellipse',space:'layer',center:[.25,.5],size:[.4,.6],feather:.2} as const;
const compile=(mask:unknown,kind='image',attrs='')=>compileDescriptiveRoot(parseMarkdownDescriptive('# video\nwidth:180 height:320 fps:10\n\n## Test\n- '+kind+' src:a.png duration:2 '+attrs+' mask:'+JSON.stringify(mask)));
describe('picture masks',()=>{
 it('round trips strict native mask JSON into both compiled image/video streams and marks geometry opaque',()=>{
  for(const kind of ['image','video']){
   const root=compile(ellipse,kind);
   expect(root.children[0].children[0].mask).toEqual(ellipse);
   expect(timelineOccurrences(root,[],'picture').clips[0]).toMatchObject({geometry:'opaque',mask:ellipse});
  }
 });
 it('validates shape, space, feather, keyframe order and rejects unknown fields',()=>{
  for(const invalid of [{...ellipse,space:'source'},{...ellipse,size:[0,1]},{...ellipse,feather:2},{...ellipse,extra:true},{...ellipse,keyframes:[{time:1,center:[.5,.5],size:[.4,.4],feather:.5},{time:1,center:[.5,.5],size:[.4,.4],feather:.2}]},{type:'gradient',space:'layer',angle:90,start:.7,end:.3},{type:'alpha',space:'layer',src:'../mask.png'},{type:'alpha',space:'layer',src:'https://example.test/mask.png'}])expect(()=>compile(invalid)).toThrow(/mask/i);
  expect(()=>compile(ellipse,'audio')).toThrow(/mask/i);
  expect(()=>compile(ellipse,'image','style:"mask-image:none"')).toThrow(/conflicting CSS/);
 });
 it('interpolates local presentation seconds and holds endpoints',()=>{
  const m=validateAuthoredMask({...ellipse,keyframes:[{time:2,center:[.75,.5],size:[.8,.2],feather:.8}]});
  if(m.type!=='ellipse')throw Error('ellipse expected');
  expect(maskAt(m,1)).toMatchObject({center:[.5,.5],size:[.6000000000000001,.4],feather:.5});
  expect(maskAt(m,3)).toMatchObject({center:[.75,.5],size:[.8,.2],feather:.8});
  expect(maskCSS(m,1).maskImage).toContain('at 50% 50%');
  const r=validateAuthoredMask({...ellipse,type:'rectangle'});
  expect(maskCSS(r,0)).toMatchObject({maskComposite:'intersect'});
  expect(maskCSS(validateAuthoredMask({type:'gradient',space:'layer',angle:90,start:.2,end:.8}),0).maskImage).toContain('transparent 20%,black 80%');
 });
 it('collects alpha mask assets and rejects missing or escaping files',()=>{
  const dir=mkdtempSync(join(tmpdir(),'markcut-mask-'));
  try{
   const tree=compile({type:'alpha',space:'layer',src:'mask.png'});
   expect(collectTreeAssets(tree).map(r=>r.field)).toContain('mask.src');
   expect(validateAssetsRelative(tree,dir).join(" ")).toContain("Missing local alpha mask");
   expect(validateLocalAssetsExist(tree,dir).join(' ')).toContain('mask.src');
   writeFileSync(join(dir,'a.png'),'a');writeFileSync(join(dir,'mask.png'),'a');
   expect(validateLocalAssetsExist(tree,dir)).toEqual([]);
   expect(validateAssetsRelative(tree,dir)).toEqual([]);
   rmSync(join(dir,'mask.png'));symlinkSync('/etc/hosts',join(dir,'mask.png'));
   expect(validateLocalAssetsExist(tree,dir).join(' ')).toContain('not a confined local file');
   expect(validateAssetsRelative(tree,dir).join(' ')).toContain('not a confined local file');
   expect(validPictureMask({type:'alpha',space:'layer',src:'https://example.test/frozen.png'})).toBe(true);
  }finally{rmSync(dir,{recursive:true,force:true})}
 });
});
