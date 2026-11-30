/**
 * Native preview video selector. All compiled outputs live under one control:
 * original film, named Markdown variants, Editor Decisions and documents.
 */
import * as React from "react";
import type {PreviewDocumentData} from "./PreviewDocument";

export function VariantBar({documents=[],selectedDocument=null,onDocumentChange}: {documents?:PreviewDocumentData[]; selectedDocument?:string|null; onDocumentChange?:(id:string|null)=>void} = {}) {
  const [variants, setVariants] = React.useState<string[]>([]);
  const currentVariant = (typeof window !== "undefined" ? (window as any).VARIANT : null) || "default";

  React.useEffect(() => {
    const refresh=()=>fetch("/api/video-info")
      .then((response) => response.json())
      .then((info) => {
        if (Array.isArray(info.variants)) setVariants(info.variants);
      })
      .catch(() => {});
    void refresh();
    window.addEventListener("refresh-player",refresh);
    return ()=>window.removeEventListener("refresh-player",refresh);
  }, []);

  if (!variants.length || variants.length+documents.length <= 1) return null;

  return <select
    id="video-selector"
    aria-label="Video selector"
    title="Select video"
    value={selectedDocument||currentVariant}
    onChange={event => {
      const variant=event.currentTarget.value;
      if(documents.some(doc=>doc.id===variant)){onDocumentChange?.(variant);return;}
      if(variant===currentVariant){onDocumentChange?.(null);return;}
      window.location.assign(variant==="default"?"/":"/"+encodeURIComponent(variant));
    }}
    style={{maxWidth:190,minWidth:110,padding:"6px 28px 6px 10px",background:"#20252e",color:"#eee",
      border:"1px solid #414955",borderRadius:8,fontSize:12,cursor:"pointer",textOverflow:"ellipsis"}}
  >
    {variants.map(variant =>
      <option value={variant} key={variant}>{variant==="default"?"Original":variant==="editor-decisions"?"Editor Decisions":variant}</option>
    )}
    {documents.map(doc=><option key={doc.id} value={doc.id}>{doc.title}</option>)}
  </select>;
}
