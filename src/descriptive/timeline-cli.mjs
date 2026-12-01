// Read-only evidence view of the actual authored Markdown, not a new timeline.
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import * as yaml from "js-yaml";
import {parseMarkdownDescriptive} from "../player/pipeline.mjs";
try {
  const args=process.argv.slice(2);
  if(args.length!==1||!args[0].endsWith(".md"))throw Error("Usage: markcut timeline <video.md>");
  const markdown=readFileSync(resolve(args[0]),"utf8");
  const match=/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/.exec(markdown);
  const metadata=match?yaml.load(match[1]):{};
  const tree=parseMarkdownDescriptive(markdown);
  console.log(JSON.stringify({storyId:metadata?.story_id??null,tree}));
}catch(e){console.error(e.message);process.exitCode=1;}
