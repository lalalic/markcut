import {it,expect,afterAll} from 'vitest';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const root=resolve(import.meta.dirname,'..'), dir=mkdtempSync(join(tmpdir(),'vision-prompt-scope-'));
afterAll(()=>rmSync(dir,{recursive:true,force:true}));
const cli=join(root,'src/render/cli.mjs');
const env={...process.env,MARKCUT_QUEUE_ENABLED:'0'};
const run=(args:string[])=>spawnSync(process.execPath,[cli,'vision',...args],{cwd:root,encoding:'utf8',env,timeout:90000});
it('bounds supplements in Unicode characters before inference and isolates show-prompts',()=>{
 const result=run(['--show-prompts','--itt-instruct','图'.repeat(500),'--vtt-instruct','VTT_ONLY','--segment-instruct','SEG_ONLY']);
 expect(result.status).toBe(0);const text=result.stdout;
 const image=text.split('## image-perception')[1].split('## video-perception')[0];
 const video=text.split('## video-perception')[1].split('## detect-scenes')[0];
 const seg=text.split('## detect-scenes')[1].split('## candidate-evidence')[0];
 expect(image).toContain('图'.repeat(500));expect(image).not.toMatch(/VTT_ONLY|SEG_ONLY/);
 expect(video).toContain('VTT_ONLY');expect(video).not.toContain('SEG_ONLY');expect(seg).toContain('SEG_ONLY');expect(seg).not.toContain('VTT_ONLY');
 const oversize=run(['--show-prompts','--segment-instruct','隐'.repeat(501)]);expect(oversize.status).not.toBe(0);expect(oversize.stderr).toContain('500 characters');expect(oversize.stderr).not.toContain('隐'.repeat(20));
 expect(run(['--show-prompts','--instruct','a','--segment-instruct','b']).status).not.toBe(0);
});
it('actual provider prompts are scoped, successful whole VTT reused across segmentation changes, failure retains source and stderr',()=>{
 const media=join(dir,'media');mkdirSync(media);const log=join(dir,'calls.jsonl');
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=s=160x90:r=8:d=3','-c:v','libx264',join(media,'002.mov')]);
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:s=80x60','-frames:v','1',join(media,'001.png')]);
 writeFileSync(join(media,'002.vtt'),'WEBVTT\n\n00:00.000 --> 00:02.000\nSpeech evidence.\n');
 const adapter=join(dir,'adapter.mjs');writeFileSync(adapter,`import {appendFileSync} from 'node:fs';const [mode,prompt]=process.argv.slice(2);appendFileSync(${JSON.stringify(log)},JSON.stringify({mode,prompt})+'\\n');if(mode==='segment'){if(prompt.includes('FAIL_SECRET')){console.error('Command failed: --prompt '+prompt);console.error('Agents Relay control command failed: inference did not produce a final answer');process.exit(7);}console.log(JSON.stringify({'0to3000':{description:'Source event',vision:'An observed scene.',visionStatus:'observed'}}));}else console.log('ORIENTATION_CW=0; CONFIDENCE=high\\nAn observed scene.');`);
 const cmd=(mode:string)=>`${JSON.stringify(process.execPath)} ${JSON.stringify(adapter)} ${mode} {prompt_quoted}`;
 const common=[media,'--itt',cmd('itt'),'--vtt',cmd('vtt'),'--agent',cmd('segment'),'--itt-instruct','ITT_ONLY','--vtt-instruct','VTT_ONLY'];
 // Agent uses the quoted {prompt} placeholder, not {prompt_quoted}.
 common[6]=cmd('segment').replace('{prompt_quoted}','{prompt}');
 const first=run([...common,'--segment-instruct','SEG_ONLY']);expect(first.status,first.stderr).toBe(0);
 const read=()=>readFileSync(log,'utf8').trim().split('\n').map(x=>JSON.parse(x));const calls=read();
 expect(calls.find(x=>x.mode==='itt').prompt).toContain('ITT_ONLY');expect(calls.find(x=>x.mode==='itt').prompt).not.toMatch(/VTT_ONLY|SEG_ONLY/);
 expect(calls.find(x=>x.mode==='vtt').prompt).toContain('VTT_ONLY');expect(calls.find(x=>x.mode==='vtt').prompt).not.toMatch(/ITT_ONLY|SEG_ONLY/);
 expect(calls.find(x=>x.mode==='segment').prompt).toContain('SEG_ONLY');expect(calls.find(x=>x.mode==='segment').prompt).not.toMatch(/ITT_ONLY|VTT_ONLY/);
 const failed=run([...common,'--segment-instruct','FAIL_SECRET']);expect(failed.status).not.toBe(0);expect(failed.stderr).toContain('Semantic segmentation failed for 002.mov');expect(failed.stderr).toContain('exit 7');expect(failed.stderr).toContain('inference did not produce a final answer');expect(failed.stderr).not.toMatch(/FAIL_SECRET|Command failed: --prompt|Candidates:/);
 expect(read().slice(calls.length).map(x=>x.mode)).toEqual(['segment']);
},120000);
