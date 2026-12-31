// Reads the first sheet of an Excel workbook (.xlsx) into rows of text, the same shape parseCSV()
// gives -- so a church can upload the spreadsheet it already has (a Google Form download, a register
// typed in Excel) without saving it as CSV first. No library: an .xlsx file is a zip of XML files,
// unzipped here with the browser's own DecompressionStream and read with a few regular expressions
// (no DOMParser, so the same code runs in the Node tests).
//
// What Excel stores as numbers is turned back into what the person typed:
//   dates      -> 2001-06-13 (with the time, 2025-02-16T14:08:41, when the cell shows one; a time alone -> 08:30:00)
//   numbers    -> plain digits, never 2.43E+18 (a phone typed as a number keeps every digit Excel kept)
// Old .xls files (Excel 97-2003) are a different, binary format and are not read here.

export function isXlsx(file) {
  return /\.xlsx$/i.test(file?.name ?? '') || file?.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

export async function readXlsx(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const zip = listZip(bytes);
  const text = async (name) => {
    const e = zip.get(name);
    return e ? new TextDecoder().decode(await unzipEntry(bytes, e)) : null;
  };
  const workbook = await text('xl/workbook.xml');
  if (!workbook) throw new Error('This is not an Excel workbook (.xlsx).');
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbook);
  const sheetPath = await firstSheetPath(workbook, await text('xl/_rels/workbook.xml.rels'));
  const sheet = await text(sheetPath);
  if (!sheet) throw new Error('The workbook has no sheet to read.');
  const strings = parseSharedStrings(await text('xl/sharedStrings.xml'));
  const dateStyles = parseDateStyles(await text('xl/styles.xml'));
  return parseSheet(sheet, strings, dateStyles, date1904);
}

// ---- zip ----
function listZip(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('This file is not an Excel workbook (.xlsx), or it is damaged.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map();
  for (let n = 0; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { method, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function unzipEntry(b, { method, size, local }) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
  const raw = b.subarray(start, start + size);
  if (method === 0) return raw;
  if (method !== 8) throw new Error('This workbook uses a kind of compression the app cannot read.');
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ---- workbook parts ----
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`)); return m ? decode(m[1]) : null; };
// All the text in an element, joining rich-text runs (<r><t>..</t></r>) and skipping phonetic hints (<rPh>).
const textOf = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

async function firstSheetPath(workbook, rels) {
  const first = workbook.match(/<sheet\b[^>]*>/);
  const rid = first && (attr(first[0], 'r:id') ?? attr(first[0], 'id'));
  if (rels && rid) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(m[0], 'Id') !== rid) continue;
      const target = attr(m[0], 'Target');
      return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    }
  }
  return 'xl/worksheets/sheet1.xml';
}

export function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
}

// Which cell styles show a number as a date (Excel keeps dates as day counts and only the style says so).
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const BUILTIN_TIME_ONLY = new Set([18, 19, 20, 21, 45, 46, 47]), BUILTIN_DATETIME = new Set([22]);
export function parseDateStyles(xml) {
  const styles = []; // per style index: null (not a date), 'date', 'datetime' or 'time'
  if (!xml) return styles;
  const custom = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) custom.set(Number(attr(m[0], 'numFmtId')), attr(m[0], 'formatCode') ?? '');
  const xfs = xml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/);
  if (!xfs) return styles;
  for (const m of xfs[0].matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    if (custom.has(id)) {
      const code = custom.get(id).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase(); // drop quoted text, colours, escaped characters
      const hasDay = /[dy]/.test(code), hasTime = /[hs]/.test(code);
      styles.push(hasDay ? (hasTime ? 'datetime' : 'date') : hasTime && !/[0#]/.test(code) ? 'time' : /m/.test(code) && !/[0#]/.test(code) ? 'date' : null);
    } else styles.push(BUILTIN_DATE_FORMATS.has(id) ? (BUILTIN_TIME_ONLY.has(id) ? 'time' : BUILTIN_DATETIME.has(id) ? 'datetime' : 'date') : null);
  }
  return styles;
}

// ---- cells ----
const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const pad = (n) => String(n).padStart(2, '0');

export function excelDate(serial, kind, date1904 = false) {
  const ms = Math.round((serial + (date1904 ? 1462 : 0) - 25569) * 86400) * 1000; // days since 1970-01-01, to the second
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return kind === 'time' ? time : kind === 'datetime' ? `${day}T${time}` : day;
}

// A number exactly as digits: 2.4347738100243702E+18 -> "2434773810024370200", 47 -> "47", 0.5 -> "0.5".
// Done on the text itself: going through a JavaScript number would invent digits (…370176).
export function plainNumber(raw) {
  const t = String(raw).trim();
  const sci = t.match(/^(-?)(\d+)(?:\.(\d+))?[eE]\+?(\d+)$/);
  if (sci) {
    const [, sign, int, frac = '', exp] = sci;
    const digits = int + frac, point = int.length + Number(exp);
    if (point >= digits.length) return sign + (digits + '0'.repeat(point - digits.length)).replace(/^0+(?=\d)/, '');
    return sign + `${digits.slice(0, point)}.${digits.slice(point)}`.replace(/^0+(?=\d)/, '');
  }
  if (/^-?\d+$/.test(t)) return t;
  const n = Number(t);
  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : t;
}

export function parseSheet(xml, strings = [], dateStyles = [], date1904 = false) {
  const rows = [];
  const data = xml.match(/<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>|<sheetData\b[^>]*\/>/);
  if (!data || !data[1]) return rows;
  for (const rm of data[1].matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
    const rowNo = Number(attr(rm[1] ?? rm[3] ?? '', 'r')) || rows.length + 1;
    const row = [];
    let next = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = cm[1], inner = cm[2] ?? '';
      const ref = attr(tag, 'r');
      const i = ref ? colIndex(ref) : next;
      next = i + 1;
      const type = attr(tag, 't'), style = Number(attr(tag, 's') ?? 0);
      const v = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1];
      let value = '';
      if (type === 's') value = strings[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'str' || type === 'e') value = v != null ? decode(v) : '';
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (v != null && v !== '') value = dateStyles[style] ? excelDate(Number(v), dateStyles[style], date1904) : plainNumber(v);
      row[i] = value;
    }
    while (rows.length < rowNo - 1) rows.push([]); // keep blank rows blank, so row numbers still line up
    rows.push(Array.from(row, (c) => c ?? ''));
  }
  // Every row as wide as the widest, like a CSV.
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => (r.length < width ? [...r, ...Array(width - r.length).fill('')] : r));
}
