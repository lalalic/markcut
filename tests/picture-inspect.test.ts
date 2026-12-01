import {describe,it,expect} from 'vitest';
import {parseMarkdownDescriptive,compileDescriptiveRoot} from '../src/player/pipeline.mjs';
import {projectBox,pixelStats,chooseFrames} from '../src/inspect/picture.mjs';
import {timelineOccurrences} from '../src/inspect/timeline.mjs';
import {sampleTimes,validateSpatial} from '../src/vision/spatial.mjs';

describe('native picture authoring and evidence',()=>{
  it('preserves independent editor-selected image and video framing through the installed compiler',()=>{
    const root=compileDescriptiveRoot(parseMarkdownDescriptive('# video\nwidth:180 height:320 fps:10 layout:series\n\n## Scene\nlayout:parallel\n- video src:a.mp4 duration:2 fit:cover objectPosition:[1,0.5]\n- image src:b.jpg duration:2 fit:contain objectPosition:[0,1]'));
    expect(root.children[0].children[0]).toMatchObject({type:'video',fit:'cover',objectPosition:[1,.5]});
    expect(root.children[0].children[1]).toMatchObject({type:'image',fit:'contain',objectPosition:[0,1]});
    for(const x of ['[1.1,0.5]','[0.5]','[0.5,-1]','[0.5,"right"]']){
      expect(()=>compileDescriptiveRoot(parseMarkdownDescriptive('# video\n\n## Scene\n- video src:a.mp4 duration:1 objectPosition:'+x))).toThrow(/objectPosition/);
    }
  });
  it('validates explicit grade and blend controls and rejects duplicate CSS',()=>{
    const compile=(attrs:string)=>compileDescriptiveRoot(parseMarkdownDescriptive('# video\n\n## Scene\n- image src:a.jpg duration:1 '+attrs)).children[0].children[0];
    expect(compile('filter:"brightness(1.1) contrast(1.2)" blendMode:soft-light opacity:0.3')).toMatchObject({filter:'brightness(1.1) contrast(1.2)',blendMode:'soft-light',opacity:.3});
    for(const value of ['filter:"url(test)"','filter:"contrast(9)"','filter:"grayscale(2)"','opacity:1.1','blendMode:wrong','filter:"brightness(1.2)" style:"filter:contrast(2)"'])expect(()=>compile(value)).toThrow();
  });
  it('detects a known right-hand subject clipped by cover and retained by authored alignment',()=>{
    const bbox=[265/320,30/180,40/320,100/180];
    expect(projectBox(bbox,[320,180],[180,320],'cover',[.5,.5]).visibleFraction).toBe(0);
    expect(projectBox(bbox,[320,180],[180,320],'cover',[1,.5]).visibleFraction).toBe(1);
    expect(projectBox(bbox,[320,180],[180,320],'contain').visibleFraction).toBe(1);
  });
  it('reports actual RGB/luma samples without claiming subjective grading',()=>{
    const p=pixelStats(Buffer.from([0,0,0,255,255,255]),2,1);
    expect(p.rgbMean).toEqual([127.5,127.5,127.5]);
    expect(p.darkFraction).toBe(.5);expect(p.brightFraction).toBe(.5);
    expect(p.contrastRange).toBe(255);expect(p.edgeGradient).toBe(255);
  });
  it('validates source boxes, rejects fabricated rows and bounds sampling',()=>{
    expect(sampleTimes(10,{'0to5000':{},'5000to10000':{}})).toEqual([0,2.5,7.5,9.75]);
    const s=validateSpatial({samples:[{frame:1,subjects:[{label:'hands',bbox:[.1,.2,.3,.4],confidence:'high',visibility:'visible'}]},{frame:2,subjects:[{label:'bad',bbox:[.9,.9,.3,.4]}]}]},[0,1,2]);
    expect(s.status).toBe('partial');expect(s.samples.map(x=>x.status)).toEqual(['observed','partial','unverified']);
    expect(s.samples[0].subjects[0].label).toBe('hands');expect(s.samples[1].subjects).toEqual([]);
  });
  it('maps rhythm stills and retimed source time, flags effects rather than making geometry guesses',()=>{
    const doc='# video\nwidth:180 height:320 fps:10 layout:series\n\n## Hook\n- rhythm spots:[0,1] duration:2\n  - image src:a.jpg\n  - image src:b.jpg\n\n## Action\n- video src:a.mp4 startFrom:4 endAt:8 duration:2 playbackRate:2 effects:[fadeIn]';
    const {fps,total,clips}=timelineOccurrences(compileDescriptiveRoot(parseMarkdownDescriptive(doc)),[],'picture');
    expect(clips.map(c=>[c.kind,c.startFrame,c.endFrame])).toEqual([['image',0,10],['image',10,20],['video',20,40]]);
    expect(clips[2]).toMatchObject({sourceStart:4,rate:2,geometry:'opaque'});
    expect(chooseFrames('0,2.5',fps,total,clips)).toEqual([0,25]);
    expect(()=>chooseFrames('4',fps,total,clips)).toThrow();
  });
});
