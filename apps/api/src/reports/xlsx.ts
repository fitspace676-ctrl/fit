import type { ReportXlsxCell } from '@fit/types';

/**
 * A minimal, dependency-free XLSX (Office Open XML SpreadsheetML) writer for the
 * admin reports export (T4.8).
 *
 * An `.xlsx` is a ZIP of XML parts. The gym reports are bounded aggregates (a
 * handful to a few dozen rows), so the whole workbook is assembled in memory and
 * returned as a `Buffer` rather than streamed — true streaming would need the
 * central directory rewritten at the end anyway, and buys nothing at this size.
 *
 * We keep the workbook deliberately tiny: one worksheet, numbers written as bare
 * `<v>` values, text written as inline strings (`t="inlineStr"`) so there is no
 * shared-string table to maintain, and a styles part holding only a bold header. Entries are stored
 * uncompressed (ZIP method 0) with a hand-computed CRC-32 — no `zlib`, no archive
 * dependency — which is valid for every spreadsheet reader.
 */

/** Precomputed CRC-32 (IEEE 802.3) lookup table for the ZIP entry checksums. */
const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of a buffer, as an unsigned 32-bit integer. */
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Escape the five XML-significant characters and drop control chars XML forbids. */
function xmlEscape(value: string): string {
  return (
    value
      // Strip C0 control characters (except tab/newline/CR) that XML 1.0 forbids.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
  );
}

/** The A1-style column letter(s) for a zero-based column index (0 → A, 26 → AA). */
function columnLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Trim a caller-supplied worksheet name to Excel's rules: at most 31 characters,
 * none of the reserved `\ / ? * [ ] :`, non-empty. Falls back to `Report`.
 */
function sanitizeSheetName(name: string): string {
  const cleaned = name
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned.length > 0 ? cleaned : 'Report';
}

/** Column width bounds, in Excel character units. */
const MIN_COLUMN_WIDTH = 8;
const MAX_DATA_COLUMN_WIDTH = 50;

/**
 * Approximate display width of a string in Excel character units. Georgian (and
 * other non-Latin) glyphs render noticeably wider than the default font's digit,
 * which is what the unit is measured in, so they count for more.
 */
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0x7f ? 1.3 : 1;
  }
  return width;
}

/**
 * A width per column, wide enough that the header is never cut or wrapped and the
 * data fits up to {@link MAX_DATA_COLUMN_WIDTH}.
 */
function columnWidths(headers: string[], rows: ReportXlsxCell[][]): number[] {
  const count = Math.max(headers.length, ...rows.map((r) => r.length));
  const widths: number[] = [];
  for (let col = 0; col < count; col++) {
    const header = displayWidth(headers[col] ?? '');
    let data = 0;
    for (const row of rows) {
      const cell = row[col];
      if (cell) data = Math.max(data, displayWidth(String(cell.value)));
    }
    const width = Math.max(MIN_COLUMN_WIDTH, header + 2, Math.min(data + 2, MAX_DATA_COLUMN_WIDTH));
    widths.push(Math.ceil(width));
  }
  return widths;
}

/** Style index (see {@link STYLES_XML}) for the bold header row. */
const HEADER_STYLE = 1;

/** Two cell formats: the default, and a bold one for the header row. */
const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

/**
 * Render a worksheet: the header row bold and frozen at the top, columns sized to
 * their content, then the data rows.
 */
function sheetXml(headers: string[], rows: ReportXlsxCell[][]): string {
  const allRows: ReportXlsxCell[][] = [
    headers.map((h): ReportXlsxCell => ({ type: 'text', value: h })),
    ...rows,
  ];

  let body = '';
  allRows.forEach((cells, rowIdx) => {
    const rowNum = rowIdx + 1;
    const style = rowIdx === 0 ? ` s="${HEADER_STYLE}"` : '';
    let rowXml = `<row r="${rowNum}">`;
    cells.forEach((cell, colIdx) => {
      const ref = `${columnLetter(colIdx)}${rowNum}`;
      if (cell.type === 'number' && Number.isFinite(cell.value)) {
        rowXml += `<c r="${ref}"${style}><v>${cell.value}</v></c>`;
      } else {
        const text = cell.type === 'text' ? cell.value : String(cell.value);
        rowXml += `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
      }
    });
    rowXml += '</row>';
    body += rowXml;
  });

  const widths = columnWidths(headers, rows);
  const cols =
    widths.length > 0
      ? `<cols>${widths
          .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
          .join('')}</cols>`
      : '';
  const frozenHeader =
    headers.length > 0
      ? '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews>'
      : '';

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    frozenHeader +
    cols +
    `<sheetData>${body}</sheetData>` +
    '</worksheet>'
  );
}

/** One file to place in the ZIP: its archive path and its raw bytes. */
interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * Pack entries into a ZIP archive using the STORED (uncompressed) method with a
 * fixed 1980-01-01 timestamp (deterministic output). Emits the local file headers
 * + data, then the central directory, then the end-of-central-directory record —
 * the standard ZIP layout every reader expects.
 */
function zipStored(entries: ZipEntry[]): Buffer {
  const DOS_TIME = 0;
  const DOS_DATE = 0x0021; // 1980-01-01
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed to extract
    local.writeUInt16LE(0, 6); // general purpose flag
    local.writeUInt16LE(0, 8); // compression method: stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18); // compressed size
    local.writeUInt32LE(size, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra field length
    localParts.push(local, nameBuf, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory header signature
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed to extract
    central.writeUInt16LE(0, 8); // general purpose flag
    central.writeUInt16LE(0, 10); // compression method: stored
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra field length
    central.writeUInt16LE(0, 32); // file comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42); // relative offset of local header
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + entry.data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  end.writeUInt16LE(0, 4); // number of this disk
  end.writeUInt16LE(0, 6); // disk with central directory
  end.writeUInt16LE(entries.length, 8); // entries on this disk
  end.writeUInt16LE(entries.length, 10); // total entries
  end.writeUInt32LE(centralBuf.length, 12); // central directory size
  end.writeUInt32LE(offset, 16); // central directory offset
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralBuf, end]);
}

/** One worksheet in a workbook — its tab name, header row, and typed data rows. */
export interface WorkbookSheet {
  name: string;
  headers: string[];
  rows: ReportXlsxCell[][];
}

/**
 * Make sheet tab names unique, which Excel requires and which a drill-down can
 * otherwise violate on its own: two sections may legitimately share a title, and
 * the 31-character trim can collide two long ones that differed only past the cut.
 * A duplicate gets a ` 2`, ` 3`, … suffix, trimmed back inside the limit.
 */
function uniqueSheetNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((raw) => {
    const base = sanitizeSheetName(raw);
    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }
    for (let n = 2; ; n += 1) {
      const suffix = ` ${n}`;
      const candidate = base.slice(0, 31 - suffix.length) + suffix;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
  });
}

/**
 * Build an XLSX workbook with one worksheet per {@link WorkbookSheet}, and return
 * it as a `Buffer` ready to write to the HTTP response.
 *
 * A drill-down report is several tables of different shapes, and stacking them
 * into one sheet with blank rows between would produce a file no spreadsheet can
 * sort or pivot. One tab each is what makes the export usable to the accountant
 * it exists for.
 */
export function buildWorkbook(sheets: WorkbookSheet[]): Buffer {
  const safe = sheets.length > 0 ? sheets : [{ name: 'Report', headers: [], rows: [] }];
  const names = uniqueSheetNames(safe.map((sheet) => sheet.name));

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    safe
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join('') +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbook =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `<sheets>${names
      .map((name, i) => `<sheet name="${xmlEscape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets>` +
    '</workbook>';

  const workbookRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    safe
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('') +
    `<Relationship Id="rId${safe.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>';

  const entries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    ...safe.map((sheet, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(sheetXml(sheet.headers, sheet.rows), 'utf8'),
    })),
  ];

  return zipStored(entries);
}

/**
 * Build a single-sheet XLSX workbook from a header row and typed data rows —
 * the catalogue report's export, now a thin case of {@link buildWorkbook}.
 */
export function buildReportWorkbook(
  sheetName: string,
  headers: string[],
  rows: ReportXlsxCell[][],
): Buffer {
  return buildWorkbook([{ name: sheetName, headers, rows }]);
}
