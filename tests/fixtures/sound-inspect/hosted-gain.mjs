// Opt-in real Chrome/HTTPS probe; no accounts, live provider or private footage.
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:https';
import {createHash,X509Certificate} from 'node:crypto';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const scratch=mkdtempSync(join(tmpdir(),'markcut-gain-preview-'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function poll(fn,label,ms=20000){const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(20);}throw Error('Timeout: '+label);}
const servers=[];let browser,ws;
try{
 const key=join(scratch,'key.pem'),cert=join(scratch,'cert.pem');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'],{stdio:'ignore'});
 const tls={key:readFileSync(key),cert:readFileSync(cert)};
 const spki=createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({type:'spki',format:'der'})).digest('base64');
 const video=join(scratch,'source.mp4'),audio=join(scratch,'bed.wav');
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:s=180x320:r=30:d=4','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=4','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',video]);
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=880:sample_rate=48000:duration=4',audio]);
 async function serve(handler){const s=createServer(tls,handler);servers.push(s);await new Promise((r,j)=>{s.on('error',j);s.listen(0,'127.0.0.1',r);});return 'https://127.0.0.1:'+s.address().port;}
 const assets=await serve((req,res)=>{
  const file=req.url?.startsWith('/source.mp4')?video:req.url?.startsWith('/bed.wav')?audio:null;
  if(!file){res.statusCode=404;return res.end();}
  const bytes=readFileSync(file);res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Accept-Ranges','bytes');
  res.setHeader('Content-Type',file===video?'video/mp4':'audio/wav');
  const match=/bytes=(\d+)-(\d*)/.exec(req.headers.range||'');
  if(match){const a=Number(match[1]),z=match[2]?Math.min(bytes.length-1,Number(match[2])):bytes.length-1;res.statusCode=206;res.setHeader('Content-Range',`bytes ${a}-${z}/${bytes.length}`);res.setHeader('Content-Length',z-a+1);return res.end(bytes.subarray(a,z+1));}
  res.setHeader('Content-Length',bytes.length);res.end(bytes);
 });
 const {parseMarkdownDescriptive,compileDescriptiveRoot}=await import('../../../src/player/pipeline.mjs');
 const compiled=compileDescriptiveRoot(parseMarkdownDescriptive('# video\nwidth:180 height:320 fps:30 layout:parallel stt:""\n- video id:picture src:'+assets+'/source.mp4 startFrom:1 endAt:3 duration:2 gain:[[0,0.2],[0.9,0.2],[1,2],[2,2]]\n- audio id:music src:'+assets+'/bed.wav startFrom:1 endAt:3 duration:2 isBackground:true gain:[[0,2],[0.9,2],[1,0.2],[2,0.2]]\n'));
 const instrument=`
 window.__probeTaps=[];
 const connect=AudioNode.prototype.connect;
 AudioNode.prototype.connect=function(dest,...args){
   if(dest===this.context.destination){
     const a=this.context.createAnalyser();a.fftSize=2048;connect.call(this,a);window.__probeTaps.push(a);
   }
   return connect.call(this,dest,...args);
 };
 window.__readGain=()=>{
   let tones={440:0,880:0};
   for(const a of window.__probeTaps){
    const x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);const sr=a.context.sampleRate;
    for(const f of [440,880]){let re=0,im=0,w=0;for(let i=0;i<x.length;i++){const h=.5-.5*Math.cos(2*Math.PI*i/(x.length-1));w+=h;re+=x[i]*h*Math.cos(2*Math.PI*f*i/sr);im+=x[i]*h*Math.sin(2*Math.PI*f*i/sr);}tones[f]=Math.max(tones[f],2*Math.hypot(re,im)/w);}
   }
   return {time:window.__markcutPlaybackContext?.timeSeconds,tones,taps:window.__probeTaps.length,media:[...document.querySelectorAll('audio,video')].map(m=>({src:m.currentSrc,paused:m.paused,time:m.currentTime,error:m.error?.message})),alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent)};
 };
 `;
 const page=await serve((req,res)=>{
   if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(readFileSync(join(root,'src/mcp/remotion-app.bundle.js')));}
   res.setHeader('Content-Type','text/html');res.end(`<!doctype html><html><body><div id="header-tts"></div><div id="remotion-root" style="width:740px"></div><script>${instrument}\nwindow.__markcutRevision=${JSON.stringify({revisionId:'gain-probe',compiled})};</script><script src="/bundle.js"></script></body></html>`);
 });
 const chrome=process.env.MARKCUT_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
 const profile=join(scratch,'chrome');
 browser=spawn(chrome,['--headless=new','--user-data-dir='+profile,'--remote-debugging-port=0','--window-size=1100,900','--no-first-run','--no-default-browser-check','--disable-background-networking','--ignore-certificate-errors-spki-list='+spki,'about:blank'],{detached:true,stdio:'ignore'});
 const port=await poll(()=>existsSync(join(profile,'DevToolsActivePort'))&&readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0],'Chrome');
 const target=await poll(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'browser target');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){const [r,j]=pending.get(m.id);pending.delete(m.id);m.error?j(Error(JSON.stringify(m.error))):r(m.result);}if(m.method==='Runtime.exceptionThrown')console.error('browser exception',m.params.exceptionDetails.text,m.params.exceptionDetails.exception?.description);};
 const call=(method,params={})=>new Promise((r,j)=>{const id=++seq;pending.set(id,[r,j]);ws.send(JSON.stringify({id,method,params}));});
 const js=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:page});
 await poll(()=>js("Boolean(document.querySelector('[aria-label=\"Play video\"]'))"),'actual player');
 await js("document.querySelector('[aria-label=\"Play video\"]').click();true");
 async function at(t){return await poll(async()=>{const x=await js('window.__readGain()');return x.time>=t&&x.time<t+.18&&x;},'playback '+t);}
 const a=await at(.55),b=await at(1.45);
 console.log('early',JSON.stringify(a));console.log('late',JSON.stringify(b));
 assert.ok(a.tones[880]>.07&&b.tones[440]>.07,'actual audible boosted tracks');
 assert.ok(a.tones[880]>5*a.tones[440]&&b.tones[440]>5*b.tones[880],'opposing gain curves');
 assert.ok(!a.alerts.length&&!b.alerts.length,'no player alerts');
 console.log('HOSTED_HTTPS_GAIN_PASS');
}finally{
 ws?.close();if(browser?.pid)try{process.kill(-browser.pid,'SIGTERM');}catch{}
 for(const s of servers){s.closeAllConnections();await new Promise(r=>s.close(r));}
 await sleep(400);rmSync(scratch,{recursive:true,force:true});
}
