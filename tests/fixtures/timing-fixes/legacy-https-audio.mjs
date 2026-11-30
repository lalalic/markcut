// Local-only integration probe of the actual hosted preview bundle. No provider
// reload, signed-in browser, publication, credentials or original media.
import {spawn,execFileSync} from "node:child_process";
import {createServer} from "node:https";
import {createHash,X509Certificate} from "node:crypto";
import {mkdtempSync,readFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"../../..");
const scratch=mkdtempSync(join(tmpdir(),"markcut-https-audio-"));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function poll(fn,label,ms=20000){
 const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(20);}
 throw Error("Timeout: "+label);
}
const wave=(seconds,freq)=>{
 const sampleRate=48000,n=seconds*sampleRate,b=Buffer.alloc(44+n*2);
 b.write("RIFF",0);b.writeUInt32LE(b.length-8,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(sampleRate,24);b.writeUInt32LE(sampleRate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(n*2,40);
 for(let i=0;i<n;i++)b.writeInt16LE(Math.round(.25*32767*Math.sin(2*Math.PI*freq(i/sampleRate)*i/sampleRate)),44+2*i);
 return b;
};
const bed=wave(8,t=>t<2?220:t<3?440:t<4?660:t<5?880:1100),sfx=wave(1,()=>1500);
const servers=[];let browser,ws;
try{
 const key=join(scratch,"key.pem"),cert=join(scratch,"cert.pem");
 execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost","-addext","subjectAltName=DNS:localhost,IP:127.0.0.1"],{stdio:"ignore"});
 const tls={key:readFileSync(key),cert:readFileSync(cert)};
 const spki=createHash("sha256").update(new X509Certificate(tls.cert).publicKey.export({type:"spki",format:"der"})).digest("base64");
 async function serve(handler){const s=createServer(tls,handler);servers.push(s);await new Promise((r,j)=>{s.on("error",j);s.listen(0,"127.0.0.1",r);});return "https://127.0.0.1:"+s.address().port;}
 const assets=await serve((req,res)=>{
  res.setHeader("Access-Control-Allow-Origin","*");
  if(req.url==="/bed.wav"||req.url==="/sfx.wav"){
   const bytes=req.url==="/bed.wav"?bed:sfx;
   res.setHeader("Content-Type","audio/wav");
   const match=/bytes=(\d+)-(\d*)/.exec(req.headers.range||"");
   if(match){const a=Number(match[1]),z=match[2]?Math.min(bytes.length-1,Number(match[2])):bytes.length-1;res.statusCode=206;res.setHeader("Content-Range",`bytes ${a}-${z}/${bytes.length}`);res.end(bytes.subarray(a,z+1));}
   else res.end(bytes);
  }else if(req.url==="/empty.vtt"){res.setHeader("Content-Type","text/vtt");res.end("WEBVTT\n\n");}
  else{res.statusCode=404;res.end();}
 });
 const compiled={id:"root",type:"root",fps:30,width:640,height:360,durationInSeconds:10,isSeries:false,subtitle:{src:assets+"/empty.vtt"},children:[
  {id:"bed",type:"audio",src:assets+"/bed.wav",isBackground:true,start:1,end:4,startFrom:2,endAt:5,volume:.8},
  {id:"scene",type:"scene",name:"Probe",durationInSeconds:10,children:[
   {id:"picture",type:"component",start:0,end:10,jsx:"<div style={{width:'100%',height:'100%',background:'#123456'}}>Craft audio probe</div>"},
   {id:"sfx",type:"audio",src:assets+"/sfx.wav",start:2,end:3,volume:.2},
  ]}
 ]};
 // Tap actual audio graph output. The tap is not connected to the
 // destination: it does not duplicate sound or substitute a fake AudioContext.
 const instrument=`
 window.__probe={contexts:[],taps:[],starts:[],stops:[]};
 const Base=window.AudioContext;
 class ObservedAudioContext extends Base {
  constructor(...args){super(...args);this.probeId=window.__probe.contexts.length;window.__probe.contexts.push(this);}
  decodeAudioData(...args){this.probeDecoded=true;return super.decodeAudioData(...args);}
  createBufferSource(){const s=super.createBufferSource(),id=this.probeId,origStart=s.start.bind(s),origStop=s.stop.bind(s);
   let record;
   s.start=(...args)=>{record={id,args,rate:s.playbackRate.value,ended:false};window.__probe.starts.push(record);s.addEventListener('ended',()=>{record.ended=true});return origStart(...args);};
   s.stop=(...args)=>{if(record){if(!args.length||args[0]<=this.currentTime)record.stopped=true;else record.deadline=args[0];}window.__probe.stops.push(id);return origStop(...args);};
   return s;
  }
 }
 window.AudioContext=ObservedAudioContext;
 const connect=AudioNode.prototype.connect;
 AudioNode.prototype.connect=function(dest,...args){
  if(dest===this.context.destination&&this.context.probeDecoded){
   const a=this.context.createAnalyser();a.fftSize=2048;connect.call(this,a);window.__probe.taps.push({id:this.context.probeId,analyser:a});
  }
  return connect.call(this,dest,...args);
 };
 window.__readProbe=()=>{
  const p=window.__probe,t=p.taps.at(-1);let amplitude={},rms=0;
  if(t){const a=t.analyser,x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);
   const sr=a.context.sampleRate;
   rms=Math.sqrt(x.reduce((n,v)=>n+v*v,0)/x.length);
   for(const f of [220,440,660,880,1100,1500]){let re=0,im=0,w=0;for(let i=0;i<x.length;i++){const h=.5-.5*Math.cos(2*Math.PI*i/(x.length-1));w+=h;re+=x[i]*h*Math.cos(2*Math.PI*f*i/sr);im+=x[i]*h*Math.sin(2*Math.PI*f*i/sr);}amplitude[f]=2*Math.hypot(re,im)/w;}
  }
  return {time:window.__markcutPlaybackContext?.timeSeconds,rms,amplitude,
   starts:p.starts.filter(s=>p.contexts[s.id]?.probeDecoded),
   active:p.starts.filter(s=>p.contexts[s.id]?.probeDecoded&&!s.ended&&!s.stopped).length,
   audio:Array.from(document.querySelectorAll('audio')).map(a=>({src:a.currentSrc||a.src,paused:a.paused,time:a.currentTime})),
   alerts:Array.from(document.querySelectorAll('[role=alert]')).map(e=>e.textContent)};
 };
 `;
 const page=await serve((req,res)=>{
  if(req.url==="/bundle.js"){res.setHeader("Content-Type","text/javascript");res.end(readFileSync(join(root,"src/mcp/remotion-app.bundle.js")));return;}
  res.setHeader("Content-Type","text/html");res.end(`<!doctype html><html><body><div id="header-tts"></div><div id="remotion-root" style="width:740px"></div><script>${instrument}\nwindow.__markcutRevision=${JSON.stringify({revisionId:"local-probe",compiled})};</script><script src="/bundle.js"></script></body></html>`);
 });
 const chrome=process.env.MARKCUT_CHROME||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
 const profile=join(scratch,"chrome");
 browser=spawn(chrome,["--headless=new","--user-data-dir="+profile,"--remote-debugging-port=0","--window-size=1100,900","--no-first-run","--no-default-browser-check","--disable-background-networking","--ignore-certificate-errors-spki-list="+spki,"about:blank"],{detached:true,stdio:"ignore"});
 const port=await poll(()=>existsSync(join(profile,"DevToolsActivePort"))&&readFileSync(join(profile,"DevToolsActivePort"),"utf8").split("\n")[0],"Chrome");
 const target=await poll(async()=>(await(await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(t=>t.type==="page"),"browser target");
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map();
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(JSON.stringify(m.error))):r(m.result);}if(m.method==="Runtime.exceptionThrown")console.error("browser exception",m.params.exceptionDetails.text,m.params.exceptionDetails.exception?.description);};
 const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,[r,j]);ws.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const r=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 await call("Runtime.enable");await call("Page.enable");await call("Page.navigate",{url:page});
 await poll(()=>js("Boolean(document.querySelector('[aria-label=\"Play video\"]'))"),"actual player");
 await poll(()=>js("window.__probe?.contexts.some(c=>c.probeDecoded)"),"HTTPS WAV decode");
 await sleep(350);
 const button=label=>js(`document.querySelector(${JSON.stringify('[aria-label="'+label+'"]')}).click();true`);
 const seek=t=>js(`window.dispatchEvent(new CustomEvent('markcut:comment-select',{detail:{sceneId:'scene',timeSeconds:${t}}}));true`);
 const read=()=>js("window.__readProbe()");
 async function at(t){await poll(async()=>{const x=await read();return x.time>=t&&x.time<t+.15&&x;},"player time "+t,12000);const result=await read();console.log("sample",t,JSON.stringify(result));return result;}
 function tone(x,f,amp,tol=.027){assert.ok(Math.abs((x.amplitude[f]||0)-amp)<=tol,`tone ${f}: ${x.amplitude[f]} expected ${amp}`);for(const other of [220,440,660,880,1100])if(other!==f)assert.ok((x.amplitude[other]||0)<.012,`unexpected tone ${other}`);assert.ok(!x.alerts.length,JSON.stringify(x.alerts));}
 function silent(x){assert.ok(x.rms<.008,`expected silence, RMS ${x.rms}`);}
 assert.equal(await js("document.querySelector('#header-tts input')?.checked"),false,"authored mix must be the default");
 await js("document.querySelector('#header-tts input').click();true");
 assert.ok(await js("document.querySelector('#header-tts input')?.checked"));
 await button("Play video");
 silent(await at(.5));
 tone(await at(1.5),440,.2);
 await at(2.2);
 await js("window.dispatchEvent(new CustomEvent('markcut:tts-speaking',{detail:{active:true}}));true");
 const duck=await at(2.5);tone(duck,660,.056,.02);
 assert.ok(duck.audio.some(a=>a.src.endsWith("/sfx.wav")&&!a.paused),"independent SFX must remain playing in Remotion");
 assert.ok(!duck.audio.some(a=>a.src.endsWith("/bed.wav")),"HTTPS bed must have exactly one owner");
 await js("window.dispatchEvent(new CustomEvent('markcut:tts-speaking',{detail:{active:false}}));true");
 tone(await at(3.5),880,.2);
 silent(await at(4.5));
 const loop=await at(5.5);tone(loop,440,.2);
 assert.ok(loop.starts.some(s=>Math.abs(s.args[1]-2)<.001),"trim restarts on loop");
 assert.ok(loop.starts[0].deadline<=loop.starts[1].args[0],"no overlap between scheduled loop slices");
 await button("Pause video");await sleep(180);assert.equal((await read()).active,0,"pause must stop scheduled and active sources");
 await seek(2.5);await sleep(150);assert.equal((await read()).active,0,"seek while paused must not play");
 await button("Play video");const resumed=await at(2.7);tone(resumed,660,.2,.035);
 assert.ok(resumed.starts.some(s=>Math.abs(s.args[1]-3.5)<.12),"seek must resume at trimmed clip-local source time");
 await button("Mute sound");await sleep(120);silent(await read());
 await button("Unmute sound");await seek(9.4);tone(await at(9.6),440,.2,.04);
 await poll(()=>js("Boolean(document.querySelector('[aria-label=\"Play video\"]'))"),"composition ended");
 await sleep(180);assert.equal((await read()).active,0,"end must stop all scheduled sources");
 console.log("LOCAL_HTTPS_PREVIEW_AUDIO_PASS");
}finally{
 ws?.close();if(browser?.pid)try{process.kill(-browser.pid,"SIGTERM");}catch{}
 for(const s of servers){s.closeAllConnections();await new Promise(r=>s.close(r));}
 await sleep(750);rmSync(scratch,{recursive:true,force:true});
}
