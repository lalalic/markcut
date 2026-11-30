import {describe,it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectPreviewDocuments} from '../src/player/preview-documents.mjs';
import {writeVisionPreview} from '../src/vision/preview-cli.mjs';
import {fingerprintInputs} from '../src/mcp/source-fingerprint.mjs';

describe('explicit preview documents',()=>{
 it('reads only declared Markdown, keeps order, and includes bytes in the fingerprint',()=>{
  const root=mkdtempSync(join(tmpdir(),'markcut-documents-'));
  try {
   const source=join(root,'video.md');
   mkdirSync(join(root,'reviews'));
   writeFileSync(source,'---\npreviews:\n  - title: Story\n    path: ./story.md\n  - title: Review\n    path: reviews/check.md\n---\n# video\n');
   writeFileSync(join(root,'story.md'),'---\npreviews:\n  - title: Never recurse\n    path: ./secret.md\n---\n# Story');
   writeFileSync(join(root,'reviews/check.md'),'# Review');
   const a=collectPreviewDocuments(source);
   expect(a.map(x=>x.title)).toEqual(['Story','Review']);
   expect(a[0].markdown).toContain('Never recurse');
   expect(a[0].id).toMatch(/^document:[a-f0-9]{16}$/);
   const f=fingerprintInputs(source);
   writeFileSync(join(root,'story.md'),'# Revised story');
   const g=fingerprintInputs(source);
   expect(g.source.equals(f.source)).toBe(true);
   expect(g.assets).not.toEqual(f.assets);
   expect(g.documents[0].id).toBe(a[0].id);
   expect(collectPreviewDocuments(source,'# video')).toEqual([]);
  } finally {rmSync(root,{recursive:true,force:true});}
 });
 it('collects explicitly declared Vision Metadata and fingerprints changes',()=>{
  const root=mkdtempSync(join(tmpdir(),'markcut-vision-preview-'));
  try {
   const source=join(root,'video.md');writeFileSync(source,'---\nvision_meta: ./metadata.json\n---\n# video');
   const path=join(root,'metadata.json');writeFileSync(path,JSON.stringify({'clip.mov':{duration:3}}));
   const first=fingerprintInputs(source);
   expect(first.documents[0]).toMatchObject({title:'Vision Metadata',kind:'vision',path:'./metadata.json'});
   writeFileSync(path,JSON.stringify({'clip.mov':{duration:4}}));
   expect(fingerprintInputs(source).assets).not.toEqual(first.assets);
   writeFileSync(path,'invalid');expect(()=>fingerprintInputs(source)).toThrow(/Invalid vision_meta/);
   writeFileSync(path,'[]');expect(()=>fingerprintInputs(source)).toThrow(/JSON object/);
  } finally {rmSync(root,{recursive:true,force:true});}
 });
 it('fails closed for paths, symlinks, missing files, self-reference and duplicate labels',()=>{
  const root=mkdtempSync(join(tmpdir(),'markcut-documents-'));
  try {
   const dir=join(root,'run');mkdirSync(dir);
   const source=join(dir,'video.md');writeFileSync(source,'# video');
   writeFileSync(join(root,'outside.md'),'not for publication');
   writeFileSync(join(dir,'story.md'),'# Story');
   symlinkSync(join(root,'outside.md'),join(dir,'linked.md'));
   const load=path=>collectPreviewDocuments(source,'---\n'+JSON.stringify({previews:[{title:'Story',path}]})+'\n---\n# video');
   for(const path of ['../outside.md',join(root,'outside.md'),'https://example.org/story.md','linked.md','missing.md','video.md','story.json'])expect(()=>load(path),path).toThrow();
   expect(()=>collectPreviewDocuments(source,'---\npreviews: story.md\n---\n# video')).toThrow(/list/);
   expect(()=>collectPreviewDocuments(source,'---\n'+JSON.stringify({previews:[{title:'Story',path:'story.md'},{title:'Story',path:'story.md'}]})+'\n---\n# video')).toThrow(/unique/);
   writeFileSync(join(dir,'story.md'),'x'.repeat(1024*1024+1));expect(()=>load('story.md')).toThrow(/size limit/);
  } finally {rmSync(root,{recursive:true,force:true});}
 });
});

it('converts Vision metadata to a source timeline with the same built-in view',async()=>{
 const root=mkdtempSync(join(tmpdir(),'markcut-vision-convert-'));
 try{
  mkdirSync(join(root,'media'));const source=join(root,'media','metadata.json'),out=join(root,'visioner-review.md');
  writeFileSync(join(root,'media','clip.mov'),'fixture');writeFileSync(join(root,'media','image.png'),'fixture');
  writeFileSync(source,JSON.stringify({'clip.mov':{duration:14.25},'image.png':{width:300}}));
  expect(writeVisionPreview(source,out)).toEqual({preview:out,scenes:2});
  const {source:markdown,documents}=fingerprintInputs(out);expect(documents[0].kind).toBe('vision');
  const {parseMarkdownDescriptive}=await import('../src/player/pipeline.mjs');const parsed=parseMarkdownDescriptive(markdown.toString());
  expect(parsed.children.map(x=>x.children[0].duration)).toEqual([14.25,3]);
  expect(parsed.children.map(x=>x.children[0].src)).toEqual(['media/clip.mov','media/image.png']);
  expect(parsed.children.map(x=>x.name)).toEqual(['media-001-clip-mov','media-002-image-png']);
 }finally{rmSync(root,{recursive:true,force:true});}
});
