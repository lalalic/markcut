import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import * as yaml from 'js-yaml';

const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/;
const inside = (base, path) => { const rel = relative(base, path); return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };

// Deliberately read companions as inert text, never as executable Markcut DSL.
// No implicit discovery or recursive collection; only explicitly listed files.
export function collectPreviewDocuments(sourcePath, markdown = readFileSync(sourcePath, 'utf8')) {
  const match = frontmatter.exec(markdown);
  if (!match) return [];
  const metadata = yaml.load(match[1]);
  const declared = metadata?.previews;
  const vision = metadata?.vision_meta;
  const entries = declared === undefined ? [] : declared;
  if (!Array.isArray(entries) || entries.length > 32) throw Error('Frontmatter previews must be a list of at most 32 {title, path} entries');
  const base = dirname(resolve(sourcePath)), realBase = realpathSync(base), realSource = realpathSync(sourcePath), titles = new Set();
  let bytes = 0;
  const inputs = [...(vision !== undefined ? [{entry:{title:'Vision Metadata',path:vision},kind:'vision'}] : []), ...entries.map(entry=>({entry,kind:'markdown'}))];
  return inputs.map(({entry,kind}, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('Preview entry must contain title and path');
    const {title, path} = entry;
    if (typeof title !== 'string' || !title.trim() || title.length > 120 || /[\r\n]/.test(title) || titles.has(title.trim())) throw Error('Preview document needs a unique nonempty title (entry ' + (index+1) + ')');
    titles.add(title.trim());
    const extension = kind === 'vision' ? '.json' : '.md';
    if (typeof path !== 'string' || !path.trim() || isAbsolute(path) || path.includes('\\') || /^[a-z][a-z\d+.-]*:/i.test(path) || extname(path).toLowerCase() !== extension) throw Error('Preview document path must be a relative '+extension+' file: ' + title);
    const full = resolve(base, path);
    if (!inside(base, full)) throw Error('Preview document escapes source directory: ' + title);
    let real;
    try { real = realpathSync(full); } catch { throw Error('Preview document not found: ' + path); }
    if (!inside(realBase, real) || real === realSource || extname(real).toLowerCase() !== extension) throw Error('Preview document escapes source directory or references itself: ' + title);
    const info = statSync(real);
    if (!info.isFile() || info.size > 1024 * 1024 || (bytes += info.size) > 4 * 1024 * 1024) throw Error('Preview document exceeds file or collection size limit: ' + title);
    const text = readFileSync(real, 'utf8');
    if (kind === 'vision') {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw Error('Invalid vision_meta JSON: '+path); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('vision_meta must contain a JSON object keyed by media filename');
    }
    // Stable key on refresh; namespace is separate from variant names.
    const id = 'document:' + createHash('sha256').update(title.trim()).update('\0').update(path).digest('hex').slice(0,16);
    return {id, title:title.trim(), path, markdown:text, ...(kind==='vision'?{kind}: {})};
  });
}
