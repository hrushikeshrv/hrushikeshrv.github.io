// Excel export. Writes a real .xlsx file by hand (it's a zip of XML files), so the
// charts come out as native Excel charts linked to the data, not pictures.
const ExcelExport = (() => {
  // ---------- zip (stored, or deflated where the browser supports it) ----------

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) {
      return null;
    }
  }

  async function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of files) {
      const nameBytes = enc.encode(name);
      const data = enc.encode(text);
      const packed = await deflate(data);
      const body = packed || data;
      const method = packed ? 8 : 0;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(8, method, true);
      local.setUint16(12, 0x21, true); // 1980-01-01
      local.setUint32(14, crc, true);
      local.setUint32(18, body.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      parts.push(new Uint8Array(local.buffer), nameBytes, body);

      const dir = new DataView(new ArrayBuffer(46));
      dir.setUint32(0, 0x02014b50, true);
      dir.setUint16(4, 20, true);
      dir.setUint16(6, 20, true);
      dir.setUint16(10, method, true);
      dir.setUint16(14, 0x21, true);
      dir.setUint32(16, crc, true);
      dir.setUint32(20, body.length, true);
      dir.setUint32(24, data.length, true);
      dir.setUint16(28, nameBytes.length, true);
      dir.setUint32(42, offset, true);
      central.push(new Uint8Array(dir.buffer), nameBytes);
      offset += 30 + nameBytes.length + body.length;
    }
    const dirSize = central.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  // ---------- spreadsheet helpers ----------

  const xml = s => String(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function colName(i) {
    let s = '';
    for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
    return s;
  }
  const ref = (c, r) => `${colName(c)}${r + 1}`;
  const absRange = (sheet, c, r1, r2) => `'${sheet}'!$${colName(c)}$${r1 + 1}:$${colName(c)}$${r2 + 1}`;
  const absCell = (sheet, c, r) => `'${sheet}'!$${colName(c)}$${r + 1}`;

  // Excel stores dates as days since 1899-12-30.
  const excelDate = d => Date.UTC(d.y, d.m, 1) / 86400000 + 25569;
  const cents = v => Math.round(v * 100) / 100;

  // Cell style ids, matching cellXfs in STYLES below.
  const S = {
    text: 0, header: 1, money: 2, month: 3, pct: 4, title: 5, wrap: 6, moneyBold: 7,
    muted: 8, section: 9, bold: 10, moneyTop: 11, monthTop: 12, top: 13, boldTop: 14, headerRight: 15,
    moneyStrong: 16, boldTotal: 17,
  };

  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0;-&quot;$&quot;#,##0;&quot;–&quot;"/><numFmt numFmtId="165" formatCode="mmm yyyy"/><numFmt numFmtId="166" formatCode="0.0%"/></numFmts>
<fonts count="5">
<font><sz val="11"/><color rgb="FF2A2926"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FF2A2926"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="18"/><color rgb="FF2A2926"/><name val="Calibri"/><family val="2"/></font>
<font><i/><sz val="10"/><color rgb="FF77756F"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="13"/><color rgb="FF2A2926"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF0EFEA"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFCBC9BF"/></bottom><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FFCBC9BF"/></top><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="18">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="bottom" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="164" fontId="1" fillId="0" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="bottom" wrapText="1"/></xf>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  // A worksheet built row by row. Cells are null, a string, a number, or
  // { v, s, f } for a value with a style and/or a formula.
  class Sheet {
    constructor(name) {
      this.name = name;
      this.rows = [];
      this.heights = [];
      this.widths = [];
      this.merges = [];
      this.freeze = null;
      this.charts = [];
    }
    set(r, c, cell) {
      (this.rows[r] ||= [])[c] = cell;
    }
    row(r, cells, height) {
      cells.forEach((cell, c) => { if (cell != null) this.set(r, c, cell); });
      if (height) this.heights[r] = height;
    }
    toXml(drawingRelId) {
      const cellXml = (cell, r, c) => {
        if (cell == null) return '';
        const o = typeof cell === 'object' ? cell : { v: cell };
        const s = o.s ? ` s="${o.s}"` : '';
        const at = ref(c, r);
        if (o.f) return `<c r="${at}"${s}><f>${xml(o.f)}</f>${o.v != null ? `<v>${o.v}</v>` : ''}</c>`;
        if (o.v == null || o.v === '') return o.s ? `<c r="${at}"${s}/>` : '';
        if (typeof o.v === 'number') return Number.isFinite(o.v) ? `<c r="${at}"${s}><v>${o.v}</v></c>` : '';
        return `<c r="${at}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(o.v)}</t></is></c>`;
      };
      const rows = [];
      const last = Math.max(this.rows.length, this.heights.length);
      for (let r = 0; r < last; r++) {
        const cells = (this.rows[r] || []).map((cell, c) => cellXml(cell, r, c)).join('');
        const ht = this.heights[r] ? ` ht="${this.heights[r]}" customHeight="1"` : '';
        if (cells || ht) rows.push(`<row r="${r + 1}"${ht}>${cells}</row>`);
      }
      const cols = this.widths.length
        ? `<cols>${this.widths.map((w, i) => (w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '')).join('')}</cols>`
        : '';
      let pane = '';
      if (this.freeze) {
        const { rows: fr = 0, cols: fc = 0 } = this.freeze;
        const active = fr && fc ? 'bottomRight' : fr ? 'bottomLeft' : 'topRight';
        pane = `<pane${fc ? ` xSplit="${fc}"` : ''}${fr ? ` ySplit="${fr}"` : ''} topLeftCell="${ref(fc, fr)}" activePane="${active}" state="frozen"/><selection pane="${active}"/>`;
      }
      const merges = this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
${this.fitWidth ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : ''}
<sheetViews><sheetView workbookViewId="0"${this.selected ? ' tabSelected="1"' : ''} showGridLines="${this.gridLines === false ? 0 : 1}">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols}<sheetData>${rows.join('')}</sheetData>${merges}
<pageMargins left="0.5" right="0.5" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
<pageSetup orientation="landscape"${this.fitWidth ? ' fitToWidth="1" fitToHeight="0"' : ''}/>
${drawingRelId ? `<drawing r:id="${drawingRelId}"/>` : ''}
</worksheet>`;
    }
  }

  // ---------- charts ----------

  const HEX = ['2A78D6', 'EB6834', '1BAF7A', 'EDA100', 'E87BA4', '008300', '6250D6', 'E34948'];
  const INK = '5C5B56';
  const GRID = 'E5E3DC';

  function numCache(values, format) {
    const pts = values.map((v, i) => (v == null || !Number.isFinite(v) ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join('');
    return `<c:numCache><c:formatCode>${xml(format)}</c:formatCode><c:ptCount val="${values.length}"/>${pts}</c:numCache>`;
  }

  // chart: { title, kind: 'area' | 'line', sheet, catCol, firstRow, lastRow, dates, series: [{ name, col, color, values }] }
  function chartXml(ch) {
    const txt = (size, bold, color = INK) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
    const cat = `<c:cat><c:numRef><c:f>${absRange(ch.sheet, ch.catCol, ch.firstRow, ch.lastRow)}</c:f>${numCache(ch.dates, 'mmm yyyy')}</c:numRef></c:cat>`;
    const series = ch.series.map((s, i) => {
      const fill = ch.kind === 'line'
        ? `<c:spPr><a:ln w="22225" cap="rnd"><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`
        : `<c:spPr><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr>`;
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>
${s.label ? `<c:tx><c:v>${xml(s.label)}</c:v></c:tx>` : `<c:tx><c:strRef><c:f>${absCell(ch.sheet, s.col, ch.firstRow - 1)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${xml(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`}
${fill}${cat}<c:val><c:numRef><c:f>${absRange(ch.sheet, s.col, ch.firstRow, ch.lastRow)}</c:f>${numCache(s.values, '"$"#,##0')}</c:numRef></c:val>${ch.kind === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
    }).join('');

    const months = ch.dates.length;
    const short = months <= 30;
    const unit = short ? Math.max(1, Math.ceil(months / 8)) : Math.max(1, Math.ceil(months / 12 / 8));
    const noLabels = '<c:dLbls><c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>';
    const group = ch.kind === 'line'
      ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}${noLabels}<c:marker val="1"/><c:axId val="5001"/><c:axId val="5002"/></c:lineChart>`
      : `<c:areaChart><c:grouping val="stacked"/><c:varyColors val="0"/>${series}${noLabels}<c:axId val="5001"/><c:axId val="5002"/></c:areaChart>`;

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:roundedCorners val="0"/>
<c:chart>
<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1300" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1300" b="1"><a:solidFill><a:srgbClr val="2A2926"/></a:solidFill></a:rPr><a:t>${xml(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/>
<c:plotArea><c:layout/>${group}
<c:dateAx><c:axId val="5001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="${short ? 'mmm yy' : 'yyyy'}" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="CBC9BF"/></a:solidFill></a:ln></c:spPr>${txt(900, false)}<c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblOffset val="100"/><c:baseTimeUnit val="months"/><c:majorUnit val="${unit}"/><c:majorTimeUnit val="${short ? 'months' : 'years'}"/></c:dateAx>
<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="${GRID}"/></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="&quot;$&quot;#,##0" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txt(900, false)}<c:crossAx val="5001"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>
<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>
</c:plotArea>
<c:legend><c:legendPos val="t"/><c:overlay val="0"/>${txt(900, false)}</c:legend>
<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>
</c:chart>
<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="E5E3DC"/></a:solidFill></a:ln></c:spPr>
</c:chartSpace>`;
  }

  // Charts sit at fixed pixel sizes from a top-left cell.
  const EMU = 9525; // per pixel
  function drawingXml(anchors) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
${anchors.map((an, i) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${an.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${an.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${an.width * EMU}" cy="${an.height * EMU}"/>
<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`).join('\n')}
</xdr:wsDr>`;
  }

  // ---------- building the workbook from the plan ----------

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = v => '$' + Math.round(v || 0).toLocaleString('en-US');

  // Roughly how many lines wrapped text needs, so rows can be sized to fit.
  function linesFor(text, widthChars) {
    return String(text).split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / Math.max(8, widthChars * 1.1))), 0);
  }

  function build(plan, ctx) {
    const { types, terms, rates, infl, goalLabel, glides } = ctx;
    const rows = plan.rows;
    const first = rows[0].date;
    const last = rows[rows.length - 1].date;
    const today = new Date();
    const goalName = g => g.name || goalLabel(g.type);
    const shown = plan.goals.slice(0, HEX.length);

    // ----- Chart data -----
    const data = new Sheet('Chart data');
    const dataCols = [{ name: 'Month', get: r => excelDate(r.date), s: S.month, width: 11 }];
    const balanceCols = types.map(t => ({ name: t.name, get: r => cents(r.balance[t.key]), width: 16 }));
    const growthCols = [{ name: 'Money you put in', get: r => cents(r.principal), width: 16 }];
    if (plan.hasMatch) growthCols.push({ name: 'Employer match', get: r => cents(r.matchCum), width: 16 });
    growthCols.push({ name: 'Investment growth', get: r => cents(Math.max(0, r.totalBalance - r.principal - r.matchCum)), width: 16 });
    const goalCols = shown.map(g => ({
      name: goalName(g),
      get: r => (r.t >= g.offset && r.t < g.offset + g.months ? cents(g.sim.balance[r.t - g.offset]) : null),
      width: 18,
    }));
    const splitCols = types.map(t => ({ name: `${t.name} (monthly)`, get: r => cents(r.contrib[t.key] - r.lumpByType[t.key]), width: 18 }));
    const groupsOfCols = [balanceCols, growthCols, goalCols, splitCols];
    let c = 1;
    for (const grp of groupsOfCols) for (const col of grp) col.idx = c++;
    const allDataCols = [...dataCols.map(col => ({ ...col, idx: 0 })), ...groupsOfCols.flat()];
    data.row(0, allDataCols.map(col => ({ v: col.name, s: S.header })), 32);
    allDataCols.forEach(col => { data.widths[col.idx] = col.width; });
    rows.forEach((r, i) => {
      for (const col of allDataCols) {
        const v = col.get(r);
        if (v != null) data.set(i + 1, col.idx, { v, s: col.s ?? S.money });
      }
    });
    data.freeze = { rows: 1, cols: 1 };
    const dates = rows.map(r => excelDate(r.date));
    const series = (cols, colors) => cols.map((col, i) => ({ name: col.name, col: col.idx, color: colors[i], values: rows.map(col.get) }));
    const chartBase = { sheet: data.name, catCol: 0, firstRow: 1, lastRow: rows.length, dates };
    const charts = [
      { ...chartBase, kind: 'area', title: 'Projected balance by investment type', series: series(balanceCols, HEX) },
      { ...chartBase, kind: 'area', title: 'Money you put in vs. investment growth', series: series(growthCols, plan.hasMatch ? [HEX[0], HEX[2], HEX[1]] : [HEX[0], HEX[1]]) },
      { ...chartBase, kind: 'line', title: 'Progress toward each goal', series: series(goalCols, HEX) },
      { ...chartBase, kind: 'area', title: 'Where each month\'s savings go', series: series(splitCols, HEX).map((s, i) => ({ ...s, label: types[i].name })) },
    ];

    // ----- Summary -----
    const sum = new Sheet('Summary');
    sum.selected = true;
    sum.fitWidth = true;
    sum.gridLines = false;
    sum.widths = [30, 18, 13, 13, 13, 15, 16, 15, 14, 16, 15, 15];
    let r = 0;
    sum.row(r++, [{ v: 'Savings plan', s: S.title }], 28);
    sum.row(r++, [{ v: `Created ${today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}. The plan runs ${MONTHS[first.m]} ${first.y} to ${MONTHS[last.m]} ${last.y}.`, s: S.muted }]);
    r++;

    // At a glance
    const regular = row => row.total - row.lump;
    const peak = rows.reduce((a, row) => (regular(row) > regular(a) + 0.5 ? row : a), rows[0]);
    const own = plan.goals.reduce((s, g) => s + g.sim.principal[g.months - 1], 0);
    const matched = plan.goals.reduce((s, g) => s + g.sim.matchCum[g.months - 1], 0);
    const finals = plan.goals.reduce((s, g) => s + g.sim.balance[g.months - 1], 0);
    const targets = plan.goals.reduce((s, g) => s + g.target, 0);
    sum.row(r++, [{ v: 'At a glance', s: S.section }, { v: '', s: S.section }, { v: '', s: S.section }]);
    const glance = [
      ['Most you\'ll save in a month', regular(peak), `${MONTHS[peak.date.m]} ${peak.date.y}, not counting one-time lump sums`],
      ['Total of your goals', targets, `${plan.goals.length} goal${plan.goals.length === 1 ? '' : 's'}`],
      ['Total you put in', own, 'Including what you\'ve already saved'],
    ];
    if (matched > 0.5) glance.push(['From your employer', matched, 'Employer match over the whole plan']);
    glance.push(['Estimated investment growth', Math.max(0, finals - own - matched), '']);
    for (const [label, v, note] of glance) sum.row(r++, [label, { v: cents(v), s: S.moneyStrong }, { v: note, s: S.muted }]);
    r++;

    // Goals table
    sum.row(r++, [{ v: 'Your goals', s: S.section }, ...Array(11).fill({ v: '', s: S.section })]);
    const goalHead = ['Goal', 'Type', 'Term', 'Start saving', 'Due', 'Target', 'Monthly to start', 'Already saved', 'Lump sum', 'You put in', 'Employer match', 'Est. growth'];
    sum.row(r++, goalHead.map((h, i) => ({ v: h, s: i >= 5 ? S.headerRight : S.header })), 30);
    for (const g of plan.goals) {
      const put = g.sim.principal[g.months - 1];
      const mt = g.sim.matchCum[g.months - 1];
      sum.row(r++, [
        { v: goalName(g), s: S.bold }, goalLabel(g.type), terms[g.term].label,
        { v: excelDate({ y: Math.floor(g.startIdx / 12), m: g.startIdx % 12 }), s: S.month },
        { v: excelDate({ y: Math.floor((g.startIdx + g.months) / 12), m: (g.startIdx + g.months) % 12 }), s: S.month },
        { v: cents(g.target), s: S.money }, { v: cents(g.headline.value), s: S.money }, { v: cents(g.saved), s: S.money },
        { v: cents(g.lumpSum || 0), s: S.money }, { v: cents(put), s: S.money }, { v: cents(mt), s: S.money },
        { v: cents(Math.max(0, g.sim.balance[g.months - 1] - put - mt)), s: S.money },
      ]);
    }
    r++;

    // Charts, two per row
    sum.row(r++, [{ v: 'Charts', s: S.section }, ...Array(11).fill({ v: '', s: S.section })]);
    sum.row(r++, [{ v: 'These are live Excel charts drawn from the "Chart data" sheet.', s: S.muted }]);
    const pxWidths = sum.widths.map(w => Math.round(w * 7 + 5));
    const colAtPx = px => { let x = 0; for (let i = 0; i < 40; i++) { if (x >= px) return i; x += pxWidths[i] || 69; } return 8; };
    const CH_W = 560, CH_H = 330, ROWS_PER_CHART = Math.ceil(CH_H / 20) + 2;
    const anchors = [];
    charts.forEach((ch, i) => {
      if (!ch.series.length) return;
      anchors.push({ chart: ch, col: i % 2 ? colAtPx(CH_W + 16) : 0, row: r + Math.floor(i / 2) * ROWS_PER_CHART, width: CH_W, height: CH_H });
    });
    r += ROWS_PER_CHART * 2 + 1;

    // Goal details
    sum.row(r++, [{ v: 'Goal details', s: S.section }, ...Array(11).fill({ v: '', s: S.section })]);
    for (const g of plan.goals) {
      r++;
      const heading = goalName(g) === goalLabel(g.type) ? goalName(g) : `${goalName(g)} · ${goalLabel(g.type)}`;
      sum.row(r++, [{ v: heading, s: S.bold }, { v: `${fmt(g.headline.value)}/mo, ${g.headline.sub}`, s: S.muted }]);
      for (const [label, value] of g.stats) sum.row(r++, [{ v: label, s: S.top }, { v: value, s: S.top }]);
      const k = Math.min(1, g.months - 1);
      const accts = g.accountsAt(k).filter(a => a.amount > 0.5);
      if (accts.length) {
        sum.row(r++, [{ v: g.type === 'retirement' ? 'Where to put it this year' : 'Where to put it each month', s: S.boldTop }]);
        for (const a of accts) sum.row(r++, [{ v: `  ${a.name}`, s: S.top }, { v: cents(a.amount), s: S.moneyTop }]);
      }
      if (g.tips.length) {
        sum.row(r++, [{ v: 'Tips', s: S.boldTop }]);
        const tipWidth = sum.widths.reduce((a, b) => a + b, 0);
        for (const t of g.tips) {
          const text = `${t.warn ? '! ' : '• '}${t.text}`;
          sum.row(r, [{ v: text, s: S.wrap }], 15 * linesFor(text, tipWidth));
          sum.merges.push(`${ref(0, r)}:${ref(11, r)}`);
          r++;
        }
      }
    }
    r++;

    // Assumptions
    sum.row(r++, [{ v: 'Assumptions', s: S.section }, ...Array(11).fill({ v: '', s: S.section })]);
    sum.row(r++, [{ v: 'Investment type', s: S.header }, { v: 'Expected yearly return', s: S.headerRight }], 30);
    for (const t of types) sum.row(r++, [t.name, { v: (Number(rates[t.key]) || 0) / 100, s: S.pct }]);
    sum.row(r++, ['Inflation', { v: (Number(infl) || 0) / 100, s: S.pct }]);
    r++;
    sum.row(r++, [{ v: 'Investment mix by time left until the goal', s: S.bold }]);
    for (const gl of glides) {
      sum.row(r++, [{ v: gl.name, s: S.header }, ...types.map(t => ({ v: t.name, s: S.headerRight }))], 30);
      for (const st of [...gl.steps].reverse()) sum.row(r++, [st.label, ...types.map(t => ({ v: st.mix[t.key], s: S.pct }))]);
      r++;
    }
    const note = 'This is a planning tool, not financial advice. Returns are estimates and real markets go up and down. Tax figures use 2026 IRS numbers and don\'t include state taxes.';
    sum.row(r, [{ v: note, s: S.wrap }], 32);
    sum.merges.push(`${ref(0, r)}:${ref(11, r)}`);

    // ----- Monthly plan -----
    const month = new Sheet('Monthly plan');
    const mCols = [
      { name: 'Month', width: 11, s: S.month, get: row => excelDate(row.date) },
      { name: 'You save', width: 12, total: true, get: row => cents(row.total) },
    ];
    if (plan.hasMatch) mCols.push({ name: 'Employer match', width: 12, total: true, get: row => cents(row.match) });
    for (const t of types) mCols.push({ name: `Invest: ${t.name}`, width: 14, total: true, get: row => cents(row.contrib[t.key]) });
    mCols.push({ name: 'Best fit', width: 18, s: S.text, get: row => (row.total + row.match > 0.5 ? row.best.name : '') });
    mCols.push({ name: 'Balance after', width: 14, get: row => cents(row.totalBalance) });
    for (const t of types) mCols.push({ name: `Balance: ${t.name}`, width: 14, get: row => cents(row.balance[t.key]) });
    mCols.push({ name: 'Put in so far', width: 14, get: row => cents(row.principal) });
    if (plan.hasMatch) mCols.push({ name: 'Match so far', width: 13, get: row => cents(row.matchCum) });
    mCols.push({ name: 'Growth so far', width: 13, get: row => cents(Math.max(0, row.totalBalance - row.principal - row.matchCum)) });
    for (const g of plan.goals) {
      const inGoal = row => row.t >= g.offset && row.t < g.offset + g.months;
      mCols.push({ name: `${goalName(g)}: deposit`, width: 16, total: true, get: row => (inGoal(row) ? cents(g.deposits[row.t - g.offset]) : null) });
      mCols.push({ name: `${goalName(g)}: balance`, width: 16, get: row => (inGoal(row) ? cents(g.sim.balance[row.t - g.offset]) : null) });
    }
    mCols.push({ name: 'Notes', width: 60, s: S.text, get: row => row.notes.join('; ') });
    month.widths = mCols.map(col => col.width);
    month.row(0, mCols.map((col, i) => ({ v: col.name, s: i === 0 || col.s === S.text ? S.header : S.headerRight })), 45);
    rows.forEach((row, i) => mCols.forEach((col, ci) => {
      const v = col.get(row);
      if (v != null && v !== '') month.set(i + 1, ci, { v, s: col.s ?? S.money });
    }));
    const totalRow = rows.length + 1;
    month.set(totalRow, 0, { v: 'Total', s: S.boldTotal });
    mCols.forEach((col, ci) => {
      if (!col.total) return;
      const sumV = rows.reduce((s, row) => s + (col.get(row) || 0), 0);
      month.set(totalRow, ci, { f: `SUM(${ref(ci, 1)}:${ref(ci, rows.length)})`, v: cents(sumV), s: S.moneyBold });
    });
    month.freeze = { rows: 1, cols: 1 };

    // ----- Yearly plan -----
    const year = new Sheet('Yearly plan');
    const years = new Map();
    for (const row of rows) {
      if (!years.has(row.date.y)) years.set(row.date.y, { y: row.date.y, total: 0, match: 0, contrib: Object.fromEntries(types.map(t => [t.key, 0])), end: 0, notes: [] });
      const Y = years.get(row.date.y);
      Y.total += row.total;
      Y.match += row.match;
      types.forEach(t => (Y.contrib[t.key] += row.contrib[t.key]));
      Y.end = row.totalBalance;
      Y.notes.push(...row.notes.filter(n => n.startsWith('Goal reached')));
    }
    const yCols = [
      { name: 'Year', width: 8, s: S.text, get: Y => Y.y },
      { name: 'You save', width: 13, total: true, get: Y => cents(Y.total) },
    ];
    if (plan.hasMatch) yCols.push({ name: 'Employer match', width: 13, total: true, get: Y => cents(Y.match) });
    for (const t of types) yCols.push({ name: `Invest: ${t.name}`, width: 14, total: true, get: Y => cents(Y.contrib[t.key]) });
    yCols.push({ name: 'Best fit', width: 18, s: S.text, get: Y => {
      const best = types.reduce((a, b) => (Y.contrib[b.key] > Y.contrib[a.key] + 1e-9 ? b : a), types[0]);
      return Y.total + Y.match > 0.5 ? best.name : '';
    } });
    yCols.push({ name: 'Year-end balance', width: 15, get: Y => cents(Y.end) });
    yCols.push({ name: 'Goals reached', width: 60, s: S.text, get: Y => Y.notes.join('; ') });
    year.widths = yCols.map(col => col.width);
    year.row(0, yCols.map((col, i) => ({ v: col.name, s: i === 0 || col.s === S.text ? S.header : S.headerRight })), 30);
    const yList = [...years.values()];
    yList.forEach((Y, i) => yCols.forEach((col, ci) => {
      const v = col.get(Y);
      if (v != null && v !== '') year.set(i + 1, ci, { v, s: col.s ?? S.money });
    }));
    const yTotal = yList.length + 1;
    year.set(yTotal, 0, { v: 'Total', s: S.boldTotal });
    yCols.forEach((col, ci) => {
      if (!col.total) return;
      const sumV = yList.reduce((s, Y) => s + (col.get(Y) || 0), 0);
      year.set(yTotal, ci, { f: `SUM(${ref(ci, 1)}:${ref(ci, yList.length)})`, v: cents(sumV), s: S.moneyBold });
    });
    year.freeze = { rows: 1, cols: 1 };
    year.fitWidth = true;

    return { sheets: [sum, month, year, data], anchors };
  }

  function packageFiles({ sheets, anchors }) {
    const files = [];
    const overrides = [];
    sheets.forEach((sh, i) => {
      const n = i + 1;
      const hasDrawing = i === 0 && anchors.length;
      files.push([`xl/worksheets/sheet${n}.xml`, sh.toXml(hasDrawing ? 'rId1' : null)]);
      overrides.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    });
    if (anchors.length) {
      files.push(['xl/worksheets/_rels/sheet1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`]);
      files.push(['xl/drawings/drawing1.xml', drawingXml(anchors)]);
      files.push(['xl/drawings/_rels/drawing1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${anchors.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${i + 1}.xml"/>`).join('')}</Relationships>`]);
      overrides.push('<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>');
      anchors.forEach((an, i) => {
        files.push([`xl/charts/chart${i + 1}.xml`, chartXml(an.chart)]);
        overrides.push(`<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      });
    }
    files.push(['xl/styles.xml', STYLES]);
    files.push(['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView activeTab="0"/></bookViews>
<sheets>${sheets.map((sh, i) => `<sheet name="${xml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>
<definedNames>${sheets.map((sh, i) => (sh.freeze?.rows ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${xml(sh.name)}'!$1:$1</definedName>` : '')).join('')}</definedNames>
</workbook>`]);
    files.push(['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`]);
    files.push(['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`]);
    files.unshift(['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${overrides.join('\n')}
</Types>`]);
    return files;
  }

  async function toBlob(plan, ctx) {
    return zip(packageFiles(build(plan, ctx)));
  }

  async function download(plan, ctx) {
    const blob = await toBlob(plan, ctx);
    const d = new Date();
    const name = `savings-plan-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { download, toBlob };
})();
