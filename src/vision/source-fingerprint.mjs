// Spatial observations must be tied to exact source bytes, not file timestamps.
import {openSync,readSync,closeSync,fstatSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';

export function spatialSourceFingerprint(file) {
  const fd=openSync(file,'r');
  try {
    const before=fstatSync(fd);
    if(!before.isFile())throw Error('Spatial source must be a regular file');
    const hash=createHash('sha256'), buffer=Buffer.allocUnsafe(1024*1024);
    let total=0,n;
    while((n=readSync(fd,buffer,0,buffer.length,null))>0){hash.update(buffer.subarray(0,n));total+=n;}
    const after=fstatSync(fd),current=statSync(file);
    const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
    if(total!==before.size||!same(before,after)||!same(after,current))throw Error('Spatial source changed while hashing');
    return 'sha256:'+hash.digest('hex');
  }finally{closeSync(fd);}
}
