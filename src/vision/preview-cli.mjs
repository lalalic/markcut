#!/usr/bin/env node
import {readFileSync,writeFileSync,realpathSync,statSync,existsSync} from 'node:fs';
import {resolve,dirname,relative,basename,extname,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';

const inside=(base,file)=>{const r=relative(base,file);return !!r&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
const video=/\.(mov|mp4|m4v|webm)$/i, image=/\.(png|jpe?g|webp|gif|heic)$/i;
export function visionPreviewMarkdown(metadataPath,outputPath){
 const source=realpathSync(metadataPath),base=realpathSync(dirname(outputPath)),folder=dirname(source);
 if(!inside(base,source)||extname(source).toLowerCase()!=='.json')throw Error('Vision metadata must be a JSON file inside the preview directory');
 const metadata=JSON.parse(readFileSync(source,'utf8'));
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw Error('Vision metadata must be keyed by source filename');
 const lines=['---','vision_meta: '+JSON.stringify(relative(base,source).split(sep).join('/')),'---','# video','title:"Visioner · Source review" width:720 height:1280 fps:24 layout:series stt:false'];
 let count=0;
 for(const [name,item] of Object.entries(metadata)){
  if(!video.test(name)&&!image.test(name))continue;
  if(name!==basename(name)||name.startsWith('.')||/[\\\r\n]/.test(name))throw Error('Unsafe Vision source filename: '+name);
  const original=realpathSync(resolve(folder,name));
  let path=original;
  if(/\.heic$/i.test(name)){
   const proxy=item?.normalized;
   if(typeof proxy!=='string'||!proxy.startsWith('.normalized/')||!existsSync(resolve(folder,proxy)))throw Error('HEIC requires the existing Vision image proxy: '+name);
   path=realpathSync(resolve(folder,proxy));
   if(!/\.(png|jpe?g|webp)$/i.test(path)||!inside(folder,path))throw Error('Invalid HEIC Vision proxy: '+name);
  }
  if(!inside(folder,original)||!inside(folder,path)||!inside(base,path)||!statSync(path).isFile())throw Error('Vision source outside media folder: '+name);
  const src=relative(base,path).split(sep).join('/');
  const duration=video.test(name)?Number(item?.duration):3;
  if(!Number.isFinite(duration)||duration<=0)throw Error('Invalid source duration: '+name);
  const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)||'source';
  lines.push('',`## media-${String(++count).padStart(3,'0')}-${slug}`,`title:${JSON.stringify(name)} layout:series`,`- ${video.test(name)?'video':'image'} src:${JSON.stringify(src)} duration:${duration} ${video.test(name)?'volume:1 ':''}fit:contain`);
 }
 if(!count)throw Error('No supported source media in Vision metadata');
 const seed=createHash('sha256').update(lines.join('\n')).digest().readUInt32BE(0);lines.splice(4,0,'seed:'+seed);
 return {markdown:lines.join('\n')+'\n',scenes:count};
}
export function writeVisionPreview(metadataPath,outputPath){
 const output=resolve(outputPath);
 if(extname(output).toLowerCase()!=='.md')throw Error('Vision preview output must be .md');
 if(existsSync(output)&&realpathSync(output)!==output)throw Error('Vision preview output must not be a symlink');
 const {markdown,scenes}=visionPreviewMarkdown(resolve(metadataPath),output);
 writeFileSync(output,markdown,'utf8');return {preview:output,scenes};
}
if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname){
 try {const [input,flag,output,...rest]=process.argv.slice(2);if(!input||flag!=='--output'||!output||rest.length)throw Error('Usage: markcut vision-preview <metadata.json> --output <review.md>');console.log(JSON.stringify(writeVisionPreview(input,output)));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
