// Texte des documents de bureau (Word, Excel, PowerPoint, OpenDocument, RTF), extrait sans dépendance : un .docx/.xlsx/.pptx/.odt
// est une archive zip de fichiers XML. France Student refuse ces fichiers pour les modèles Claude (« Claude agents cannot read
// Word, Excel, PowerPoint, OpenDocument or RTF files », vu le 12/12, et l'envoi entier échoue) : la passerelle donne donc au
// modèle le TEXTE du document, ce qui marche pour tous les modèles.
import zlib from 'node:zlib';

export const OFFICE_EXT = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf']);
/** formats binaires d'avant 2007 : pas de texte lisible sans logiciel de bureau */
export const OLD_OFFICE_EXT = new Set(['doc', 'xls', 'ppt']);

/** Fichiers d'une archive zip → Map(nom → Buffer) ; seulement les noms acceptés par want(nom). Jamais d'exception. */
export function unzip(buf, want = () => true, { maxEntry = 50 * 1024 * 1024 } = {}) {
  const out = new Map();
  try {
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return out;
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    for (let n = 0; n < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n++) {
      const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
      const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
      const name = buf.toString('utf8', p + 46, p + 46 + nlen);
      p += 46 + nlen + xlen + clen;
      if (!want(name) || usize > maxEntry || buf.readUInt32LE(local) !== 0x04034b50) continue;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) out.set(name, Buffer.from(data));
      else if (method === 8) out.set(name, zlib.inflateRawSync(data, { maxOutputLength: maxEntry }));
    }
  } catch {}
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m));
const tidy = s => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/** paragraphe = ligne, tabulation et saut de ligne gardés, balises retirées */
function xmlText(xml, { para, tab = /<[a-z]+:tab\b[^>]*\/>/g, br = /<[a-z]+:(?:br|cr)\b[^>]*\/>/g } = {}) {
  return decode(String(xml).replace(tab, '\t').replace(br, '\n').replace(para, '\n').replace(/<[^>]+>/g, ''));
}

function docxText(files) {
  const parts = [...files.keys()].filter(n => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n))
    .sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : natural(a, b)));
  return parts.map(n => xmlText(files.get(n).toString('utf8'), { para: /<\/w:p>/g })).join('\n\n');
}

function pptxText(files) {
  const slides = [...files.keys()].filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(natural)
    .map(n => tidy(xmlText(files.get(n).toString('utf8'), { para: /<\/a:p>/g })));
  // présentation faite seulement d'images : rien à lire (le modèle le saura, au lieu de titres de diapositives vides)
  if (!slides.some(Boolean)) return '';
  return slides.map((t, i) => `--- diapositive ${i + 1} ---\n${t || '(sans texte)'}`).join('\n\n');
}

function xlsxText(files) {
  const shared = [];
  const ss = files.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  for (const si of ss.match(/<si\b[\s\S]*?<\/si>/g) || []) shared.push(decode((si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
  const wb = files.get('xl/workbook.xml')?.toString('utf8') || '';
  const names = (wb.match(/<sheet\b[^>]*>/g) || []).map(s => decode(/name="([^"]*)"/.exec(s)?.[1] || ''));
  return [...files.keys()].filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort(natural).map((n, i) => {
    const rows = [];
    for (const row of files.get(n).toString('utf8').match(/<row\b[\s\S]*?<\/row>/g) || []) {
      const cells = [];
      for (const c of row.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
        const col = /\br="([A-Z]+)\d+"/.exec(c)?.[1];
        const idx = col ? [...col].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length;
        const type = /\bt="([^"]+)"/.exec(c)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
        const inline = /<is>([\s\S]*?)<\/is>/.exec(c)?.[1];
        const val = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? decode(String(inline || '').replace(/<[^>]+>/g, '')) : decode(v ?? '');
        cells[idx] = val;
      }
      if (cells.some(x => x !== undefined && x !== '')) rows.push(Array.from(cells, x => (x ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t'));
    }
    return `--- feuille ${names[i] || i + 1} ---\n${rows.join('\n')}`;
  }).join('\n\n');
}

function odfText(files) {
  // <text:s c="3"/> : espaces (avant le retrait des balises)
  const xml = (files.get('content.xml')?.toString('utf8') || '').replace(/<text:s\b([^>]*)\/>/g, (m, at) => ' '.repeat(Math.min(200, Number(/c="(\d+)"/.exec(at)?.[1]) || 1)));
  return xmlText(xml, { para: /<\/text:(?:p|h)>/g, tab: /<text:tab\b[^>]*\/>/g, br: /<text:line-break\b[^>]*\/>/g });
}

/** RTF → texte (approché : groupes de mise en forme retirés, \par → ligne) */
export function rtfText(src) {
  let s = String(src).replace(/\{\\\*[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '')
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}\}?/g, '');
  s = s.replace(/\\'([0-9a-f]{2})/gi, (m, h) => Buffer.from([parseInt(h, 16)]).toString('latin1'))
    .replace(/\\u(-?\d+)\??/g, (m, n) => String.fromCharCode(Number(n) < 0 ? Number(n) + 65536 : Number(n)))
    .replace(/\\(?:par|line)\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
    .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/\\([{}\\])/g, '$1').replace(/[{}]/g, '');
  return s;
}

/** Texte d'un document de bureau (ext : docx, xlsx, pptx, odt, ods, odp, rtf) → texte, ou null s'il est illisible */
export function officeText(buf, ext) {
  const e = String(ext || '').toLowerCase();
  if (e === 'rtf') return tidy(rtfText(buf.toString('latin1'))) || null;
  const files = unzip(buf, n => /^(word|ppt|xl)\/|^content\.xml$/.test(n));
  const text = e === 'docx' ? docxText(files) : e === 'pptx' ? pptxText(files) : e === 'xlsx' ? xlsxText(files) : ['odt', 'ods', 'odp'].includes(e) ? odfText(files) : '';
  return tidy(text) || null;
}
