import {describe,it,expect} from 'vitest';
import {parseMarkdownDescriptive,compileDescriptiveRoot} from '../src/player/pipeline.mjs';
import {root} from '../src/schema/index';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const md=['---','story_id: story-A','---','# video','width:180 height:320 fps:10 instruction-timeline:"Show the discovery"','## Discovery instruction-shot:"Cut on action"','instruction-timeline:"Connect the gesture to reaction."','instruction-picture:"Keep the subject visible."','layout:series','- video src:a.mov startFrom:1 endAt:3 duration:2 provenance:{"source_id":"a.mov","story_beat_id":"b01","shot_id":"s1"} instruction-sound:"Keep the real audio."','- image src:b.png duration:1 instruction-text:"Keep the title clear."'].join('\n');
describe('single-timeline craft instructions',()=>{
 it('preserves root, scene and leaf reasons in the actual parsed and runtime trees',()=>{
  const d=parseMarkdownDescriptive(md);
  expect(d['instruction-timeline']).toBe('Show the discovery');
  expect(d.children[0]['instruction-shot']).toBe('Cut on action');
  expect(d.children[0]['instruction-picture']).toBe('Keep the subject visible.');
  expect(d.children[0].children[0].provenance.source_id).toBe('a.mov');
  expect(d.children[0].children[0]['instruction-sound']).toBe('Keep the real audio.');
  const r=root.parse(compileDescriptiveRoot(d));
  expect(r['instruction-timeline']).toBe('Show the discovery');
  expect(r.children[0]['instruction-timeline']).toBe('Connect the gesture to reaction.');
  expect(JSON.stringify(r)).toContain('Keep the real audio.');
  expect(JSON.stringify(r)).toContain('Keep the title clear.');
  expect(r.durationInSeconds).toBe(3);
 });
 it('reads actual authored evidence without writing another timeline',()=>{
  const dir=mkdtempSync(join(tmpdir(),'markcut-timeline-'));
  try{const file=join(dir,'video.md');writeFileSync(file,md);
   const result=spawnSync(process.execPath,['bin/markcut','timeline',file],{encoding:'utf8'});
   expect(result.status,result.stderr).toBe(0);const data=JSON.parse(result.stdout);
   expect(data.storyId).toBe('story-A');expect(data.tree.children[0].children[0].startFrom).toBe(1);
   expect(readFileSync(file,'utf8')).toBe(md);
  }finally{rmSync(dir,{recursive:true,force:true})}
 });
 it('rejects empty reasoning rather than treating it as an effect',()=>{
  expect(()=>parseMarkdownDescriptive(md.replace('Show the discovery',''))).toThrow(/instruction-timeline/);
 });
});
