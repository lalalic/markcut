import * as React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export type PreviewDocumentData = {id:string; title:string; path:string; markdown:string; kind?:'vision'};

/** Read-only Markdown; no executable HTML, images, or navigable external links. */
export function PreviewDocument({document}: {document:PreviewDocumentData}) {
  // Frontmatter can contain structured intermediate evidence. Keep it readable,
  // without interpreting it as page metadata or executing any embedded code.
  const vision = document.kind === 'vision';
  const visionEntries = React.useMemo(()=>{
    if(!vision)return [];
    try {return Object.entries(JSON.parse(document.markdown));} catch {return [];}
  },[vision,document.markdown]);
  const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/.exec(document.markdown);
  const markdown = frontmatter ? document.markdown.slice(frontmatter[0].length) : document.markdown;
  return <article id="markcut-preview-document" aria-label={document.title} style={{width:'100%',maxWidth:920,margin:'0 auto',padding:'18px 24px',boxSizing:'border-box',overflow:'auto',lineHeight:1.65,overflowWrap:'anywhere',fontSize:14,flex:'1 1 auto',minHeight:0}}>
    <style>{'#markcut-preview-document h1,#markcut-preview-document h2,#markcut-preview-document h3{margin:1em 0 .4em;line-height:1.35}#markcut-preview-document p,#markcut-preview-document ul,#markcut-preview-document ol,#markcut-preview-document pre,#markcut-preview-document table{margin:.65em 0}#markcut-preview-document ul,#markcut-preview-document ol{padding-left:1.6em}#markcut-preview-document pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:rgba(128,128,128,.1);border-radius:6px}#markcut-preview-document td,#markcut-preview-document th{padding:5px 8px;border:1px solid #8886}#markcut-preview-document table{border-collapse:collapse}'}</style>
    <div style={{fontWeight:650,fontSize:16}}>{document.title}</div>
    <div style={{opacity:.65,fontSize:12}}>{document.path} · Read-only</div>
    {vision ? <section aria-label="Vision metadata">
      <p>{visionEntries.length} media entries</p>
      {visionEntries.map(([name,data])=><details key={name} style={{borderBottom:"1px solid #8885",padding:"8px 0"}}><summary style={{cursor:"pointer",fontWeight:600}}>{name}</summary><pre>{JSON.stringify(data,null,2)}</pre></details>)}
    </section>:<>
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{a:({children})=><span>{children}</span>,img:({alt})=><span>{alt||'[image]'}</span>}}>{markdown}</ReactMarkdown>
    {frontmatter&&<details><summary>Frontmatter</summary><pre>{frontmatter[1]}</pre></details>}
    </>}
  </article>;
}
