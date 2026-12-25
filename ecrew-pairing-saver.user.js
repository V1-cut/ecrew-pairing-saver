// ==UserScript==
// @name         eCrew Pairing Saver
// @namespace    v1-cut.pairing-saver
// @version      3.26
// @description  Look-and-save only. After login, checks the previous and present bid month and every published month ahead (so a 60-day award is covered) and saves changed Rosters and Pairings (UTC + LCL) with the Unified Converter's file names. No print dialog: pairing PDFs are built by the script.
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @supportURL   https://github.com/V1-cut/ecrew-pairing-saver/issues
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/ecrew-pairing-saver.user.js
// @match        https://aims.atlasair.com/eCrew/Dashboard*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// ==/UserScript==

// ---- Unified Converter (v1-cut/UnifiedConverter app/core.js, ics.js, payroll.js, xlsx.js), bundled by esbuild. Do not edit here.
var PSConv = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // build/conv-entry.js
  var conv_entry_exports = {};
  __export(conv_entry_exports, {
    convertPairing: () => convertPairing
  });

  // ../unifiedconverter/app/ics.js
  var pad = (n) => String(n).padStart(2, "0");
  function icsStamp(ms) {
    const x = new Date(ms);
    return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00Z`;
  }
  function icsText(s) {
    return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }
  var utf8Length = (s) => unescape(encodeURIComponent(s)).length;
  function fold(line) {
    const out = [];
    let cur = "";
    for (const ch of line) {
      if (utf8Length(cur + ch) > 75) {
        out.push(cur);
        cur = " " + ch;
      } else cur += ch;
    }
    out.push(cur);
    return out.join("\r\n");
  }
  function eventUid(stdMs, flight, dep, arr) {
    return `${icsStamp(stdMs).slice(0, 8)}-${flight}-${dep}${arr}@pairing-converter`;
  }
  function icsSequence(now) {
    return Math.max(0, Math.floor((now.getTime() - Date.UTC(2020, 0, 1)) / 6e4));
  }
  function toCalendar(events, { now = /* @__PURE__ */ new Date(), calName = "Work" } = {}) {
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const seq = icsSequence(now);
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Pairing Converter//EN",
      // old name kept: golden test files match byte for byte
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      // Apple Calendar can't be made to pick a calendar on import; this is the hint
      `X-WR-CALNAME:${icsText(calName)}`
    ];
    for (const e of events) {
      lines.push(
        "BEGIN:VEVENT",
        `UID:${e.uid}`,
        `DTSTAMP:${stamp}`,
        `LAST-MODIFIED:${stamp}`,
        `SEQUENCE:${seq}`,
        `DTSTART:${icsStamp(e.start)}`,
        `DTEND:${icsStamp(e.end)}`,
        `SUMMARY:${icsText(e.summary)}`,
        `DESCRIPTION:${icsText(e.description)}`,
        `LOCATION:${icsText(e.location)}`,
        "TRANSP:OPAQUE",
        "END:VEVENT"
      );
    }
    lines.push("END:VCALENDAR");
    return lines.map(fold).join("\r\n") + "\r\n";
  }

  // ../unifiedconverter/app/core.js
  var MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  var DAY = 1440;
  function groupRows(items, tol = 3) {
    const rows = [];
    for (const it of items) {
      const str = it.str.trim();
      if (!str) continue;
      let row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
      if (!row) rows.push(row = { y: it.y, cells: [] });
      row.cells.push({ str, x: it.x });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) r.cells.sort((a, b) => a.x - b.x);
    return rows.map((r) => r.cells);
  }
  var HEADER_KEYS = {
    Flight: "flight",
    DEP: "dep",
    ARR: "arr",
    STD: "std",
    STA: "sta",
    Date: "date",
    Day: "tripDay",
    Art: "art",
    Ftp: "ftp",
    Cpl: "cpl",
    DH: "dh",
    "Tail #": "tail",
    Tail: "tail",
    AC: "ac",
    Hrs: "block",
    Limit: "fdp",
    Beg: "beg",
    End: "end"
  };
  function parseLegs(rows, refDate) {
    let cols = null;
    const legs = [];
    let lastDate = null;
    for (const cells of rows) {
      const names = cells.map((c) => c.str);
      if (names.includes("Flight") && names.includes("DEP") && names.includes("ARR")) {
        const seen = /* @__PURE__ */ new Set();
        cols = cells.filter((c) => HEADER_KEYS[c.str]).sort((a, b) => a.x - b.x).map((c) => {
          let key = HEADER_KEYS[c.str];
          if (seen.has(key)) key = "act" + key[0].toUpperCase() + key.slice(1);
          seen.add(key);
          return { key, x: c.x };
        });
        continue;
      }
      if (!cols) continue;
      const rec = {};
      for (const c of cells) {
        let col = null;
        for (const h of cols) if (h.x <= c.x + 3) col = h;
        if (col) rec[col.key] = rec[col.key] ? rec[col.key] + " " + c.str : c.str;
      }
      if (!/^[A-Z]{3}$/.test(rec.dep || "") || !/^[A-Z]{3}$/.test(rec.arr || "") || !/^\d{4}$/.test(rec.std || "")) continue;
      const sta = /^(\d{4})([+-]\d)?$/.exec(rec.sta || "");
      if (!sta) throw new Error(`Can't read STA "${rec.sta}" for flight ${rec.flight}`);
      let date = rec.date ? parseDepDate(rec.date, refDate) : lastDate;
      if (!date) throw new Error(`Missing departure date for flight ${rec.flight}`);
      lastDate = date;
      legs.push({
        flight: normaliseFlight(rec.flight),
        dep: rec.dep,
        arr: rec.arr,
        dh: /\bDH\b/.test(rec.dh || ""),
        art33: !!(rec.art || "").trim(),
        // Article 33 legs carry a mark ("-") in the Art column (OCT25)
        tail: (rec.tail || "").trim(),
        date,
        // {y, m (1-12), d}
        std: rec.std,
        sta: sta[1],
        staOffset: sta[2] ? parseInt(sta[2], 10) : 0,
        signOn: clock(rec.beg),
        signOff: clock(rec.end)
      });
    }
    return legs;
  }
  function clock(s) {
    const m = /^(\d{1,2}):(\d{2})$/.exec((s || "").trim());
    return m ? m[1].padStart(2, "0") + m[2] : "";
  }
  function normaliseFlight(f) {
    f = (f || "").replace(/\s+/g, "").toUpperCase();
    if (/^\d{1,4}$/.test(f)) return "5Y" + f;
    return f;
  }
  function parseDepDate(s, refDate) {
    const m = /^(?:[A-Za-z]{3})?(\d{1,2})([A-Za-z]{3})$/.exec(s.trim());
    if (!m) throw new Error(`Can't read date "${s}"`);
    const mon = MONTHS.indexOf(m[2].toUpperCase()) + 1;
    if (!mon) throw new Error(`Can't read month in "${s}"`);
    const ref = refDate || { y: (/* @__PURE__ */ new Date()).getUTCFullYear(), m: (/* @__PURE__ */ new Date()).getUTCMonth() + 1 };
    let y = ref.y;
    if (mon - ref.m > 6) y--;
    if (ref.m - mon > 6) y++;
    return { y, m: mon, d: parseInt(m[1], 10) };
  }
  function refDateFromName(name) {
    const m = /(\d{1,2})([A-Za-z]{3})(\d{2})(?!\d)/.exec(name || "");
    if (!m) return null;
    const mon = MONTHS.indexOf(m[2].toUpperCase()) + 1;
    return mon ? { y: 2e3 + parseInt(m[3], 10), m: mon, d: parseInt(m[1], 10) } : null;
  }
  var hhmmToMin = (s) => parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2), 10);
  var dayNumber = ({ y, m, d }) => Math.floor(Date.UTC(y, m - 1, d) / 864e5);
  function timeline(leg) {
    const day = dayNumber(leg.date);
    const std = day * DAY + hhmmToMin(leg.std);
    const sta = (day + leg.staOffset) * DAY + hhmmToMin(leg.sta);
    let on = null, off = null;
    if (leg.signOn) {
      on = day * DAY + hhmmToMin(leg.signOn);
      if (on > std) on -= DAY;
    }
    if (leg.signOff) {
      off = Math.floor(sta / DAY) * DAY + hhmmToMin(leg.signOff);
      if (off < sta) off += DAY;
    }
    return { day, on, std, sta, off };
  }
  var pad2 = (n) => String(n).padStart(2, "0");
  function hm(min, colon = true) {
    const t = (min % DAY + DAY) % DAY;
    return pad2(Math.floor(t / 60)) + (colon ? ":" : "") + pad2(t % 60);
  }
  function suffix(min, baseDay) {
    const diff = Math.floor(min / DAY) - baseDay;
    return diff === 0 ? "" : (diff > 0 ? "+" : "") + diff;
  }
  function ymd(min) {
    const dt = new Date(Math.floor(min / DAY) * 864e5);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }
  function mergeLegs(lcl, utc) {
    if (lcl.length !== utc.length) {
      throw new Error(`The LCL file has ${lcl.length} flights but the UTC file has ${utc.length}. Are they the same pairing?`);
    }
    let dutyStart = null;
    return lcl.map((l, i) => {
      const u = utc[i];
      if (l.flight !== u.flight || l.dep !== u.dep || l.arr !== u.arr) {
        throw new Error(`Flight ${i + 1} doesn't match: ${l.flight} ${l.dep}-${l.arr} (LCL) vs ${u.flight} ${u.dep}-${u.arr} (UTC). Are they the same pairing?`);
      }
      const ut = timeline(u);
      if (ut.on != null || dutyStart == null) dutyStart = ut.on ?? ut.std;
      return {
        flight: u.flight,
        dep: u.dep,
        arr: u.arr,
        dutyStartUtc: dutyStart,
        dh: l.dh || u.dh,
        tail: u.tail || l.tail,
        commercialDH: (l.dh || u.dh) && !(u.tail || l.tail),
        local: { ...timeline(l), signOn: l.signOn, signOff: l.signOff },
        utc: { ...ut, signOn: u.signOn, signOff: u.signOff }
      };
    });
  }
  var CSV_HEADERS = [
    "Date",
    "Flight",
    "From",
    "To",
    "Positioning",
    "Sign On",
    "STD",
    "STA",
    "Sign Off",
    "Flight Type",
    "Flight Detail",
    "Flight Rules",
    "SIC"
  ];
  function toCSV(legs) {
    legs = withoutGateways(legs);   // LTP carries no gateway (user, 2026-11-28)
    const lines = [CSV_HEADERS.join(",")];
    for (const leg of legs) {
      const t = leg.utc;
      // LogTen dates and sorts a leg by its own flight date + Out/STD, not the duty on time (user, 2026-11-16).
      // Before 3.0.2 a duty signing on before UTC midnight stamped its start date on every later leg.
      const d = ymd(leg.utc.std);
      lines.push([
        `${pad2(d.m)}/${pad2(d.d)}/${d.y}`,
        leg.flight,
        leg.dep,
        leg.arr,
        leg.dh ? "Y" : "",
        t.on != null ? hm(t.on) : "",
        hm(t.std),
        hm(t.sta),
        t.off != null ? hm(t.off) : "",
        leg.dh ? "Positioning" : "Line Ops",
        "",
        leg.dh ? "" : "IFR",
        "Self"
      ].map(csvCell).join(","));
    }
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }
  function csvCell(v) {
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }
  function eventFields(leg) {
    const L = leg.local, U = leg.utc;
    const localDay = Math.floor(L.std / DAY);
    const lt = (m) => m == null ? "" : hm(m) + suffix(m, localDay);
    let description = `Sign on: ${lt(L.on)}
STD: ${lt(L.std)}
STA: ${lt(L.sta)}
Sign off: ${lt(L.off)}

*all times Local`;
    if (leg.commercialDH) description += "\n\nBRN:  \nSeat:  \nMeal:  ";
    const utcDay = Math.floor(U.std / DAY);
    const location = `[${hm(U.std, false)}z - ${hm(U.sta, false)}z${suffix(U.sta, utcDay)}]` + (leg.dh ? "  DH" : "");
    return {
      start: U.on ?? U.std,
      end: U.off ?? U.sta,
      summary: `${leg.flight}${leg.dh ? "*" : ""}  ${leg.dep} ${leg.arr}`,
      description,
      location
    };
  }
  function toICS(legs, { now = /* @__PURE__ */ new Date(), calName = "Work" } = {}) {
    const ms = (min) => min * 6e4;
    return toCalendar(legs.map((leg) => {
      const f = eventFields(leg);
      return { ...f, uid: eventUid(ms(leg.utc.std), leg.flight, leg.dep, leg.arr), start: ms(f.start), end: ms(f.end) };
    }), { now, calName });
  }
  function periodTag(names, legs) {
    for (const n of names) {
      const m = /\d{1,2}([A-Za-z]{3})(\d{2})(?!\d)/.exec(n || "");
      if (m) return m[1].toUpperCase() + m[2];
    }
    if (legs && legs.length) {
      const d = ymd(legs[0].utc.std);
      return MONTHS[d.m - 1] + String(d.y).slice(2);
    }
    return "PAIRING";
  }
  function outputNames(tag) {
    return { csv: `Pairing LTP UTC ${tag}.csv`, ics: `Pairing ${tag}.ics` };
  }
  function convert({ lclRows, utcRows, lclName = "", utcName = "", now }) {
    const ref = refDateFromName(lclName) || refDateFromName(utcName);
    const lcl = parseLegs(lclRows, ref);
    const utc = parseLegs(utcRows, ref);
    if (!lcl.length || !utc.length) throw new Error("No flights found. Is this a pairing PDF?");
    const legs = mergeLegs(lcl, utc);
    const tag = periodTag([lclName, utcName], legs);
    return { legs, csv: toCSV(legs), ics: toICS(legs, { now }), names: outputNames(tag) };
  }

  // ../unifiedconverter/app/xlsx.js
  var esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  var utf8 = (s) => Uint8Array.from(unescape(encodeURIComponent(s)), (c) => c.charCodeAt(0));
  var colName = (c) => String.fromCharCode(65 + c);
  var STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="[$-C09]dd\\-mmm\\-yy;@"/></numFmts>
<fonts count="FONTS">
<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>
<font><i/><sz val="11"/><color rgb="FF808080"/><name val="Calibri"/><family val="2"/></font>
RED_FONT</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor rgb="FF000000"/></patternFill></fill>
</fills>
<borders count="5">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color auto="1"/></left><right/><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>
<border><left/><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>
<border><left style="thin"><color auto="1"/></left><right/><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>
<border><left/><right style="thin"><color auto="1"/></right><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="XFS">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="2" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="3" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="4" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="2" borderId="4" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="4" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="4" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="20" fontId="0" fillId="2" borderId="4" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
RED_XF</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
  function sheetXml(rows) {
    const out = rows.map((cells, r) => {
      const xml = cells.map(({ v, s }, c) => {
        const ref = colName(c) + (r + 1);
        if (v === "" || v == null) return `<c r="${ref}" s="${s}"/>`;
        if (typeof v === "number") return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
        return `<c r="${ref}" s="${s}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
      }).join("");
      return `<row r="${r + 1}">${xml}</row>`;
    }).join("");
    const last = colName(Math.max(...rows.map((r) => r.length)) - 1) + rows.length;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr baseColWidth="10" defaultRowHeight="15"/><sheetData>${out}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  }
  var RED_FONT = '<font><sz val="11"/><color rgb="FFFF0000"/><name val="Calibri"/><family val="2"/></font>';
  var RED_XF = '<xf numFmtId="20" fontId="3" fillId="2" borderId="4" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>';
  function xlsx(rows, { sheetName = "Sheet1", red = false } = {}) {
    return zip([
      ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
      ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ["xl/styles.xml", red ? STYLES.replace("FONTS", 4).replace("RED_FONT", RED_FONT + "\n").replace("XFS", 13).replace("RED_XF", RED_XF + "\n") : STYLES.replace("FONTS", 3).replace("RED_FONT", "").replace("XFS", 12).replace("RED_XF", "")],
      ["xl/worksheets/sheet1.xml", sheetXml(rows)]
    ]);
  }
  var CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    return c >>> 0;
  });
  function crc32(bytes) {
    let c = 4294967295;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ c >>> 8;
    return (c ^ 4294967295) >>> 0;
  }
  var DOS_TIME = 0;
  var DOS_DATE = 2026 - 1980 << 9 | 1 << 5 | 1;
  function zip(files) {
    const parts = [], central = [];
    let offset = 0;
    for (const [name, text] of files) {
      const nameBytes = utf8(name), data = utf8(text), crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      [
        [0, 67324752, 4],
        [4, 20, 2],
        [6, 0, 2],
        [8, 0, 2],
        [10, DOS_TIME, 2],
        [12, DOS_DATE, 2],
        [14, crc, 4],
        [18, data.length, 4],
        [22, data.length, 4],
        [26, nameBytes.length, 2],
        [28, 0, 2]
      ].forEach(([at2, v, n]) => n === 4 ? local.setUint32(at2, v, true) : local.setUint16(at2, v, true));
      const dir = new DataView(new ArrayBuffer(46));
      [
        [0, 33639248, 4],
        [4, 20, 2],
        [6, 20, 2],
        [8, 0, 2],
        [10, 0, 2],
        [12, DOS_TIME, 2],
        [14, DOS_DATE, 2],
        [16, crc, 4],
        [20, data.length, 4],
        [24, data.length, 4],
        [28, nameBytes.length, 2],
        [30, 0, 2],
        [32, 0, 2],
        [34, 0, 2],
        [36, 0, 2],
        [38, 0, 4],
        [42, offset, 4]
      ].forEach(([at2, v, n]) => n === 4 ? dir.setUint32(at2, v, true) : dir.setUint16(at2, v, true));
      parts.push(new Uint8Array(local.buffer), nameBytes, data);
      central.push(new Uint8Array(dir.buffer), nameBytes);
      offset += 30 + nameBytes.length + data.length;
    }
    const dirSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    [
      [0, 101010256, 4],
      [4, 0, 2],
      [6, 0, 2],
      [8, files.length, 2],
      [10, files.length, 2],
      [12, dirSize, 4],
      [16, offset, 4],
      [20, 0, 2]
    ].forEach(([at2, v, n]) => n === 4 ? end.setUint32(at2, v, true) : end.setUint16(at2, v, true));
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of all) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  // ../unifiedconverter/app/core.js - gateways (byte-identical to app/core.js)
  var BASE = "ANC";
  var airlineSeat = (f) => !/^(?:5Y|LIMO)/.test(f || "");
  function gatewaySet(legs) {
    const gw = /* @__PURE__ */ new Set();
    let i = 0;
    while (i < legs.length && airlineSeat(legs[i].flight)) i++;
    if (i > 0 && i < legs.length && legs[i - 1].arr === BASE && legs[i].dep === BASE) {
      for (let k = 0; k < i; k++) gw.add(legs[k]);
    }
    let j = legs.length - 1;
    while (j >= 0 && airlineSeat(legs[j].flight)) j--;
    if (j >= 0 && j < legs.length - 1 && legs[j].arr === BASE && legs[j + 1].dep === BASE) {
      for (let k = j + 1; k < legs.length; k++) gw.add(legs[k]);
    }
    return gw;
  }
  function withoutGateways(legs) {
    const gw = gatewaySet(legs);
    return legs.filter((l) => !gw.has(l));
  }

  // ../unifiedconverter/app/payroll.js
  var dayNo = ({ y, m, d }) => Math.round(Date.UTC(y, m - 1, d) / 864e5);
  var fromDayNo = (n) => {
    const x = new Date(n * 864e5);
    return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
  };
  var minutes = (hhmm) => parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(2), 10);
  function payrollRows(all) {
    const legs = withoutGateways(all);
    if (!legs.length) return [];
    const flights = legs.map((l, i) => ({
      i,
      day: dayNo(l.date),
      arrDay: dayNo(l.date) + l.staOffset,
      flight: l.flight + (l.dh ? "*" : ""),
      route: `${l.dep} ${l.arr}`,
      dh: l.dh,
      art33: !!l.art33,
      dep: minutes(l.std),
      arr: minutes(l.sta),
      arrStation: l.arr
    }));
    const last = flights.length - 1;
    const rows = [];
    for (let day = flights[0].day; day <= flights[last].day; day++) {
      const today = flights.filter((f) => f.day === day);
      if (!today.length) {
        const before = flights.filter((f) => f.day < day).pop();
        rows.push({
          date: fromDayNo(day),
          repeat: false,
          flight: "",
          route: before.arrStation,
          tse: 2,
          dh: false,
          art33: false,
          dep: null,
          arr: null
        });
        continue;
      }
      today.forEach((f, k) => rows.push({
        date: fromDayNo(day),
        repeat: k > 0,
        flight: f.flight,
        route: f.route,
        tse: f.i === 0 ? 1 : f.i === last ? 3 : k > 0 ? "" : 2,
        dh: f.dh,
        art33: f.art33,
        dep: f.dep,
        arr: f.arr
      }));
    }
    for (const day of workDays(all, legs).reverse()) {
      rows.unshift({
        date: fromDayNo(day),
        repeat: false,
        flight: "WORK",
        route: BASE,
        tse: "",
        dh: false,
        art33: false,
        dep: null,
        arr: null
      });
    }
    return rows;
  }
  // AIMS's "First Duty Day" marker. Confirmed against Crew Detailed Payroll Report APR26
  // (04/01), JUL26 (07/13) and AUG26 (08/10): WORK carries NO credit on either side. Only the
  // leading-gateway cause is derivable from the pairing - the company opens the pairing on the
  // day it hotels the crew in base. AUG26's 0.13 h of rig came from a 06:20z report the next
  // day (40 min inside the previous 07:00z day); that needs the roster, so it stays a hand
  // entry. The row carries no T S/E, so it can never manufacture credit.
  function workDays(all, kept) {
    const firstDay = dayNo(kept[0].date);
    const gw = gatewaySet(all);
    const days = /* @__PURE__ */ new Set();
    for (const l of all) if (gw.has(l) && dayNo(l.date) < firstDay) days.add(dayNo(l.date));
    return [...days].sort((a, b) => a - b);
  }
  var S = { headA: 1, head: 2, headTime: 3, noteA: 4, note: 5, noteTime: 6, date: 7, text: 8, mid: 9, time: 10, dateRepeat: 11 };
  var HEADER = ["Date", "Flight", "Route", "T S/E", "DH", "OT", "Art33", "DEP", "ARR"];
  var NOTES = ["(##-XXX-##)", "-", "-", '"0.5,1,2,3"', '"Y"', "0.5,1,2,3…", '"Y"', "##:##", "##:##"];
  var serial = (date) => dayNo(date) - dayNo({ y: 1899, m: 12, d: 30 });
  function payrollSheet(rows) {
    const line = (cells, styles) => cells.map((v, c) => ({ v, s: styles[c] }));
    const sheet = [
      line(HEADER, [S.headA, S.head, S.head, S.head, S.head, S.head, S.head, S.headTime, S.headTime]),
      line(NOTES, [S.noteA, S.note, S.note, S.note, S.note, S.note, S.note, S.noteTime, S.noteTime])
    ];
    for (const r of rows) {
      sheet.push([
        { v: serial(r.date), s: r.repeat ? S.dateRepeat : S.date },
        { v: r.flight, s: S.text },
        { v: r.route, s: S.text },
        { v: r.tse, s: S.mid },
        { v: r.dh ? "Y" : "", s: S.mid },
        { v: "", s: S.mid },
        // OT: not in the pairing
        { v: r.art33 ? "Y" : "", s: S.mid },
        { v: r.dep == null ? "" : r.dep / 1440, s: S.time },
        { v: r.arr == null ? "" : r.arr / 1440, s: S.time }
      ]);
    }
    return sheet;
  }
  function toPayroll(legs) {
    const rows = payrollRows(legs);
    return { rows, bytes: xlsx(payrollSheet(rows), { sheetName: "Payroll" }) };
  }

  // build/conv-entry.js
  var rowsOf = (pages) => pages.flatMap((items) => groupRows(items));
  /**
   * keep: optional array of booleans, one per leg in order, as the app's own flight selection
   * (app.js applySelection): only ticked legs go into the CSV, ICS and payroll sheet. Each leg keeps
   * its own sign on / off and duty date, so leaving out a duty's first leg does not move its sign on
   * to the next one. Omit keep (or pass all true) and the output is exactly what 3.0.2 produced.
   * `legList` is what the picker needs to draw its duty groups.
   */
  function convertPairing({ utcPages, lclPages, utcName, lclName, now, keep }) {
    const utcRows = rowsOf(utcPages), lclRows = rowsOf(lclPages);
    const r = convert({ lclRows, utcRows, lclName, utcName, now });
    const rawUtc = parseLegs(utcRows, refDateFromName(utcName));
    if (rawUtc.length !== r.legs.length) throw new Error(`Payroll read ${rawUtc.length} flights but the pairing has ${r.legs.length}.`);
    const pick = (arr) => keep ? arr.filter((_, i) => keep[i] !== false) : arr;
    const legs = pick(r.legs), payLegs = pick(rawUtc);
    if (!legs.length) throw new Error("No flights were selected.");
    const pay = toPayroll(payLegs);
    const whole = legs.length === r.legs.length;
    return {
      csv: whole ? r.csv : toCSV(legs),
      ics: whole ? r.ics : toICS(legs, { now }),
      xlsx: pay.bytes,
      legs: legs.length,
      total: r.legs.length,
      // v3.22 - what the CSV and XLSX ACTUALLY carry. `legs` / `total` count ticked flights, but
      // toCSV and payrollRows both drop gateways AFTER the pick (a gateway is an unpaid commute to
      // or from base and carries no converter row), so a report built on `legs` overstates the
      // files whenever a gateway is ticked. Counted here rather than at the call site so the two
      // can never drift.
      csvLegs: withoutGateways(legs).length,
      csvTotal: withoutGateways(r.legs).length,
      partial: !whole,
      legList: r.legs.map((l) => ({ flight: l.flight, dep: l.dep, arr: l.arr, dh: !!l.dh, tail: l.tail || "", dutyStart: l.dutyStartUtc, on: l.utc.on ?? null, std: l.utc.std, sta: l.utc.sta, off: l.utc.off ?? null }))
    };
  }
  return __toCommonJS(conv_entry_exports);
})();
// ---- end of the bundled converter


/*
 * LOOK AND SAVE ONLY.
 * This script only ever calls the read-only endpoints below. It never confirms, acknowledges,
 * requests, bids, or changes a setting, and it never touches the "Confirm all changes" button.
 *   /eCrew/Dashboard/GetMenu  (Menu A1)    opens Crew Schedule > My Schedule (the site's own menu call)
 *   /eCrew/CrewSchedule/Retrieve           \ the schedule shown on My Schedule for a period
 *   /eCrew/CrewSchedule/SchedulerEvents    /
 *   /eCrew/CrewSchedule/RetrieveFLT1       link to a pairing's details page
 *   /eCrew/Reports/RunReport               link to the roster report viewer
 *   /AIMS/OKDetails/Main                   pairing details page (read; its text is copied into a PDF here)
 *   /AIMS/CrewScheduleReport/...Invoke     roster report: exportTo pdf / txt
 *
 * v2.0 (2026-11-13): one run after login does everything, with no input:
 *   My Schedule -> present bid month -> next bid month (and the month just ended, once it is being tracked).
 *   A month's roster is saved when it is new or changed; a pairing is saved when it is new or changed.
 *   Pairing PDFs are made in the browser from the details page (same layout as eCrew's print), so
 *   nothing waits for a print dialog.
 *   v2.2: "Save folder…" (once) makes the script write files straight into a folder, for browsers that ask
 *   where to save every download.
 *   v2.3: each saved pairing is also converted (the Unified Converter's own code, bundled below): LogTen CSV,
 *   calendar ICS and payroll XLSX, into Work/Rostering/Claude Inbound of the save folder. TRNG tag for training travel.
 *   v3.0: any device, no save dialogs. With the companion "upload helper" userscript installed, nothing is
 *   downloaded: every file is uploaded to a private GitHub repository (the drop box) and an always-on Mac pulls
 *   them into iCloud Drive > Downloads. What has been saved is remembered in that repository too, so every
 *   device continues the same letters. Without the helper it falls back to a save folder, then to downloads.
 *   Pairing names: Pairing [OT|TFDO] UTC|LCL <rostering day of the first duty><letter>; the rostering day
 *   starts at 07:00z. OT = eCrew marks that day "$", TFDO = "S".
 *   v3.1: the panel's "Check, choose and save..." does the same run but stops with everything prepared and
 *   nothing saved, and lets the user tick whole items, duty periods or single flights -- the same selection
 *   the Unified Converter app offers. The automatic run after login and "Check and save now" are unchanged.
 *   A pairing's two PDFs are always saved whole; a part selection narrows only the converter outputs, which
 *   are then named "... part". Rosters and pairing PDFs always save completely (user, 2026-11-17); fragments
 *   are for the LogTen CSV, the calendar ICS and the payroll XLSX only.
 *   v3.2: state keeps a per-leg snapshot beside each pairing's fingerprint, so the picker marks every flight
 *   CHANGED or NEW against the last save, lists the flights that have gone, and ticks only the new and
 *   changed ones by default ("Only changes" restores that) -- the fragment the user wants is pre-selected.
 *   v3.26: the panel has a "Stop", enabled only while a run is going. It is cooperative, not a kill: the item
 *   under way is finished -- a save is all-or-nothing across its five outputs -- and the run then stops before
 *   the next month, trip, letter reservation or save. An eCrew request already in flight is not aborted, so the
 *   stop lands at the next boundary. With the picker open, Stop closes it and saves nothing.
 */

(function () {
  'use strict';

  // ================================================================ naming (pure)

  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const pad2 = n => String(n).padStart(2, '0');
  const monTag = (y, m) => MONTHS[m - 1] + String(y).slice(2);            // 2026, 11 -> NOV26
  const dayTag = (y, m, d) => pad2(d) + monTag(y, m);                      // 07NOV26

  // Pairing revision letters: none (rank 0), a=1, b=2 ... skipping f; F = final (rank 100).
  //
  // A manual save that has to go INTO an established order doubles the letter (user, 2026-12-15):
  //
  //     a b c d dd de df e g h F
  //
  // The second character is a plain a-z and orders the inserts among themselves, so both shapes
  // already on disk read correctly: 10DEC26dd and 10DEC26gg (second letter at or after the base)
  // and 10DEC26ea and 10DEC26ga (second letter restarting at "a"). "df" is legal where a bare "f"
  // is not - f is reserved only as the terminal F. A doubled letter ranks between its base and the
  // next primary letter (d = 4, dd = 4.04, de = 4.05, df = 4.06, ea = 5.01, e = 5, g = 6, ga = 6.01,
  // gg = 6.07), which is what keeps the disk floor right: the save after any "d?" is "e", not "dg".
  //
  // Ranking on the second letter's ABSOLUTE position matters: an earlier cut measured it from the
  // base letter, which made "ga" and "ea" rank null - invisible to rankFloorFromNames(), the very
  // fault this is here to prevent. Both are on disk.
  //
  // THE SAVER NEVER MINTS A DOUBLED LETTER. nextPairing() always steps to the next primary letter;
  // doubling exists so a hand-filed revision is READ rather than passed over, which is how the
  // stray '10DEC26f' went invisible to rankFloorFromNames().
  const PAIRING_LETTERS = 'abcdeghijklmnopqrstuvwxyz';
  const ALPHA = 'abcdefghijklmnopqrstuvwxyz';
  const pairingSuffix = rank => {
    if (rank === 0) return '';
    const whole = Math.floor(rank), k = Math.round((rank - whole) * 100);
    if (whole === 100) return k ? 'F' + ALPHA[k - 1] : 'F';          // F, then Fa, Fb after a post-final change
    const base = PAIRING_LETTERS[whole - 1];
    if (!base) return null;
    if (!k) return base;
    const y = ALPHA[k - 1];
    return y ? base + y : null;
  };
  /** '' -> 0, 'a' -> 1 ..., 'dd' -> 4.01, 'F' -> 100, 'Fa' -> 100.01; null if not a valid suffix. */
  const pairingRank = s => {
    if (s === '') return 0;
    if (s === 'F') return 100;
    if (/^F[a-z]$/.test(s)) return 100 + (ALPHA.indexOf(s[1]) + 1) / 100;
    if (/^[a-z]$/.test(s)) { const i = PAIRING_LETTERS.indexOf(s); return i >= 0 ? i + 1 : null; }
    if (/^[a-z]{2}$/.test(s)) {
      const i = PAIRING_LETTERS.indexOf(s[0]);                      // base must be a primary letter (never 'f')
      const k = ALPHA.indexOf(s[1]) + 1;                            // ordered by the SECOND letter, a..z
      return i >= 0 ? (i + 1) + k / 100 : null;
    }
    return null;
  };

  /**
   * Name for a pairing save.
   * key: trip date token (19NOV26). fp: fingerprint of the UTC legs. allFlown: every operated leg has actual times.
   * last: {rank, fp} from the previous save of this trip, or null.
   * Returns {suffix, rank, unchanged}.
   */
  function nextPairing(key, fp, allFlown, last) {
    // v3.5 - completion outranks "the fingerprint has not moved": the F version must be saved, or
    // the skip this release widened would swallow the one save that matters most.
    const becameFinal = allFlown && (!last || last.rank < 100);
    if (last && last.fp === fp && !becameFinal) return { rank: last.rank, suffix: pairingSuffix(last.rank), unchanged: true };
    if (allFlown) return { rank: 100, suffix: 'F', unchanged: false };
    if (!last) return { rank: 0, suffix: '', unchanged: false };
    if (last.rank >= 100) return { rank: 100, suffix: 'F', unchanged: false };   // after F, stay F
    // Step to the next PRIMARY letter: from 'd' and from any of 'dd'/'de'/'df' the next save is 'e'.
    const rank = Math.min(Math.floor(last.rank) + 1, PAIRING_LETTERS.length);
    return { rank, suffix: pairingSuffix(rank), unchanged: false };
  }

  // tag: 'OT' (worked on days off) or 'TFDO' (swapped in a TFDO), as in "Pairing OT UTC 12NOV26"; '' otherwise.
  const pairingFileNames = (key, suffix, tag) => ({
    utc: `Pairing ${tag ? tag + ' ' : ''}UTC ${key}${suffix}`,
    lcl: `Pairing ${tag ? tag + ' ' : ''}LCL ${key}${suffix}`,
  });

  /** 19NOV26 -> 2026-11-19 */
  const keyIso = key => { const m = /^(\d{2})([A-Z]{3})(\d{2})$/.exec(key || ''); return m ? `20${m[3]}-${pad2(MONTHS.indexOf(m[2]) + 1)}-${m[1]}` : null; };

  /**
   * eCrew's day indicators (",$,D  ,M") -> 'OT' for $ (paid day off worked), 'TFDO' for S (swapped in a TFDO), else ''.
   * Training travel on days off (pairing label TR.., e.g. TR15) is not true OT (paid above guarantee, but no
   * extended-day bonus): it gets 'TRNG' instead, as in "Pairing TRNG UTC 02NOV26" (user, 2026-11-13).
   */
  function tagOf(indicators, title) {
    const parts = String(indicators || '').split(',').map(x => x.trim());
    if (parts.includes('$')) return /^TR/i.test(String(title || '').trim()) ? 'TRNG' : 'OT';
    return parts.includes('S') ? 'TFDO' : '';
  }

  /** Names of the converter's outputs for one saved pairing version (19NOV26b). */
  const outputFileNames = tag => ({ csv: `Pairing LTP UTC ${tag}.csv`, ics: `Pairing ${tag}.ics`, xlsx: `Payroll ${tag}.xlsx` });

  /**
   * Bid / roster month (user, 2026-11-07): calendar months, except
   *   JAN = 01JAN–30JAN, FEB = 31JAN–01MAR, MAR = 02MAR–31MAR.
   */
  function bidMonth(y, m) {
    let from = { y, m, d: 1 };
    let to = { y, m, d: new Date(Date.UTC(y, m, 0)).getUTCDate() };
    if (m === 1) to = { y, m: 1, d: 30 };
    if (m === 2) { from = { y, m: 1, d: 31 }; to = { y, m: 3, d: 1 }; }
    if (m === 3) from = { y, m: 3, d: 2 };
    const iso = p => `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
    return { y, m, from, to, fromIso: iso(from), toIso: iso(to) };
  }
  const num = p => p.y * 10000 + p.m * 100 + p.d;

  /** The bid month a date falls in. */
  function bidMonthOf(p) {
    for (const [y, m] of [[p.y, p.m], [p.m === 12 ? p.y + 1 : p.y, p.m === 12 ? 1 : p.m + 1], [p.m === 1 ? p.y - 1 : p.y, p.m === 1 ? 12 : p.m - 1]]) {
      const b = bidMonth(y, m);
      if (num(b.from) <= num(p) && num(p) <= num(b.to)) return b;
    }
    return bidMonth(p.y, p.m);
  }

  /** Step a bid month by +1 / -1. */
  const shiftBidMonth = (b, k) => { const i = b.y * 12 + (b.m - 1) + k; return bidMonth(Math.floor(i / 12), (i % 12) + 1); };

  /**
   * Name for a roster save.
   *   before the bid month starts: Roster UTC NOV26, then a, b ... on each changed save
   *   once it has started:         Roster UTC 07NOV26 (day saved), letters for more changed saves that day
   *   bid month complete:          Hours UTC NOV26
   * LCL copies: the same name with LCL. last: {base, letter, fp} or null.
   */
  function nextRoster(bid, today, fp, last, force) {
    const t = num(today);
    const mon = monTag(bid.y, bid.m);

    let kind, base;
    if (t > num(bid.to)) { kind = 'hours'; base = `Hours UTC ${mon}`; }
    else if (t < num(bid.from)) { kind = 'pre'; base = `Roster UTC ${mon}`; }
    else { kind = 'day'; base = `Roster UTC ${dayTag(today.y, today.m, today.d)}`; }

    if (last && last.fp === fp && !force && !(kind === 'hours' && last.base !== base)) {
      // Nothing changed: keep the previous name. (The first look after the month ends still saves Hours.)
      return { base: last.base, letter: last.letter, unchanged: true, kind, ...rosterFileNames(last.base, last.letter) };
    }
    let letter = '';
    if (last && last.base === base) letter = last.letter ? String.fromCharCode(last.letter.charCodeAt(0) + 1) : 'a';
    return { base, letter, unchanged: false, kind, ...rosterFileNames(base, letter) };
  }

  const rosterFileNames = (base, letter) => ({ utc: base + letter, lcl: base.replace(' UTC ', ' LCL ') + letter });

  // Small stable hash for fingerprints (FNV-1a, 32-bit, hex).
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  /**
   * v3.5 - a flight row's time column is overwritten by the actuals as the trip runs
   * ("10:50 - 19:05" becomes "A10:52 - A18:57/00:02"), so the scheduled and the actual values share
   * one column and cannot be told apart by pattern. The times are therefore blanked out of the
   * fingerprint on flight rows, and the flights are judged by the pairing test instead; a schedule
   * retime still reaches the roster, because a pairing that changed forces the roster save (doRun).
   * Blanked: clock values on any line carrying an airport pair (XXX - XXX), and on any line that is
   * nothing but numbers (the month total row). Everything else - hotel rows and their confirmation
   * numbers, transport rows, memos, standby / rest / training / leave rows, crew - is hashed as it
   * stands, so a booking that lands with the actuals still counts as a change.
   */
  const AIRPORT_PAIR = /\b[A-Z]{3}\s*-\s*[A-Z]{3}\b/;
  const NUMERIC_ONLY = /^[\d\s:.\/+-]+$/;
  // The actual form carries a field the scheduled one does not ("A09:20 - A21:22/01:20" against
  // "10:55 - 13:15"), so the tokens are removed rather than replaced, and the separators left
  // behind are squeezed; what survives is the row without any clock value in it.
  const blankTimes = l => l.replace(/\b[AE]?\d{1,4}:\d{2}\b/g, '').replace(/[\s/]+/g, ' ').trim();
  const rosterLine = l => (AIRPORT_PAIR.test(l) || NUMERIC_ONLY.test(l)) ? blankTimes(l) : l;

  const rosterLines = text => text.split(/\r?\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(l => l && !/^Generated on /i.test(l));

  // Roster text export -> fingerprint (ignores the "Generated on ..." footer).
  const rosterFingerprint = text => hash(rosterLines(text).map(rosterLine).join('\n'));

  /**
   * The fingerprint as every version up to 3.4 computed it, kept for one purpose: a record written
   * before 3.5 holds one of these, and a bare mismatch against the new fingerprint would make every
   * tracked month look changed on the first 3.5 run. If the old fingerprint still matches, nothing
   * has moved and the record is simply re-based; if it does not, the roster really has changed and
   * takes the ordinary path. `fpv: 2` marks a record as holding the 3.5 fingerprint.
   */
  const rosterFingerprintV1 = text => hash(rosterLines(text).join('\n'));

  const tr = v => String(v == null ? '' : v).trim();
  const isLeg = s => /^[A-Z]{3}$/.test(tr(s.Departure)) && /^[A-Z]{3}$/.test(tr(s.Arrival)) && /^\d{4}$/.test(tr(s.Std));
  // v3.25 - the rest block, by Kind, which the 22 Dec fixture proved exact: 3 is the rest block and
  // 13 a 24-hour window, and no leg shares either. Kind 3 also carries the "REF:" continuation line
  // that follows each hotel row, so only a row whose Flight holds a duration ("23:49") is a rest row.
  const isRestRow = s => (+s.Kind === 3 && /^\d{1,3}:\d{2}$/.test(tr(s.Flight))) || +s.Kind === 13;
  // How a rest row reads once rendered: "Rest <hotel> - <phone>" or "Rest: Tue15Dec 01:28 - ...",
  // and the 24-hour window's own marker. Data, not a UI label, so it does not move with the language.
  const isRestText = t => /^Rest\b/.test(tr(t)) || tr(t) === '24HR';

  /**
   * The date in a pairing's file name: the ROSTERING DAY of its first duty. A rostering day runs
   * 07:00z to 07:00z (user, 2026-11-13), so a 06:20z sign on on 11 Dec belongs to 10 Dec -> 10DEC26.
   * First duty = the first leg with a sign on (travel to the gateway before it has none); a pairing
   * with no sign on at all uses its first departure. eCrew counts days from 01 Jan 1980 and gives
   * sign on as minutes on that scale (UtcTimes.aDutybeg).
   */
  function rosterDayKey(sectors) {
    const legs = (sectors || []).filter(isLeg);
    const u = s => s.UtcTimes || {};
    const duty = legs.find(s => u(s).aDutybeg > 0);
    let min = duty ? u(duty).aDutybeg : null;
    if (min == null && legs[0] && u(legs[0]).aDepDay > 0 && u(legs[0]).aStd >= 0) min = u(legs[0]).aDepDay * 1440 + u(legs[0]).aStd;
    if (min == null) return null;
    const d = new Date(Date.UTC(1980, 0, 1) + Math.floor((min - 420) / 1440) * 86400000);
    return dayTag(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  /**
   * The rostering day a trip is ALREADY saved under, if any. eCrew hangs a pairing on a rostering
   * day (the WORK code puts it before the first departure date) and leaves it there; rosterDayKey
   * recomputes that day from the first duty's sign on, so a retime or a delay that carries the
   * sign on across 07:00z makes it compute a different day and renames the trip. The saved day
   * wins: a trip is identified by eCrew's route + duty day (state's `id`), not by its clock.
   * (user, 2026-12-13: a delay moved L2893 from 10DEC26 to 11DEC26.)
   * Several entries for one id should not happen; the highest rank is taken, deterministically.
   */
  function savedKeyFor(pairings, id) {
    if (!id) return null;
    const hits = Object.keys(pairings || {}).filter(k => pairings[k] && pairings[k].id === id);
    if (!hits.length) return null;
    return hits.sort((a, b) => (pairings[b].rank || 0) - (pairings[a].rank || 0))[0];
  }

  // Pairing details model (UTC page) -> {key, fp, allFlown, title, legs, flights}
  function pairingInfo(model) {
    const cap = model.UtcScreenCaption || model.LStationScreenCaption || '';
    const m = /on (\d{1,2}) ([A-Za-z]{3}) (\d{2})/.exec(cap);
    const sectors = model.Sectors || [];
    const key = rosterDayKey(sectors) || (m ? pad2(m[1]) + m[2].toUpperCase() + m[3] : null);   // eCrew's own date only as a fallback
    const legs = sectors.filter(isLeg);
    // v3.5 - Atd / Ata are NOT in the fingerprint: actual times replacing estimated ones are not a
    // change (user, 2026-11-29). They are still read below, for the F test.
    const fp = hash(sectors.map(s => [s.Flight, s.Departure, s.Arrival, s.DHD, s.Tail, s.Std, s.Sta, s.DepDay,
      s.Dutybeg, s.Dutyend].map(tr).join('|')).join('\n'));
    // Final (F) once every operated leg has actual times. Deadheads never get actuals on a commercial
    // flight, so they are not waited for; a pairing of deadheads only never becomes F.
    const operated = legs.filter(s => tr(s.DHD) === '');
    // eCrew puts the state in the value: 'A1749' actual, 'E1815' estimated, '' neither (confirmed 2026-11-14).
    // A leg counts as flown only with an actual DEPARTURE and ARRIVAL; mid-air legs have Atd but no Ata.
    const flown = s => /^A/i.test(tr(s.Atd)) && /^A/i.test(tr(s.Ata));
    const allFlown = operated.length > 0 && operated.every(flown);
    const title = (/Pairing (\S+)/.exec(cap) || [])[1] || '';
    return { key, fp, allFlown, title, legs: legs.length, flights: legs.map(s => tr(s.Flight)), caption: cap, restRows: sectors.filter(isRestRow).length };
  }

  /** Trips in a list of My Schedule events (resource A = current, PUB = published): one per pairing. */
  function tripsOf(events, published) {
    const want = published ? 'PUB' : 'A';
    const trips = new Map();
    for (const e of events || []) {
      if (e.resource !== want) continue;
      const p = String(e.id).split('_');
      const croute = p[3], cday = p[2];
      if (!(+croute > 0)) continue;                                   // hotels, off days, training sessions
      const k = croute + '_' + cday;
      const label = String(e.text || '').split(/\r?\n/)[0].trim();
      const start = String(e.start);
      const t = trips.get(k);
      if (!t) trips.set(k, { id: k, croute, cday, ver: e.ver || 0, pub: want === 'PUB', label, start, end: String(e.end) });
      else { if (start < t.start) t.start = start; if (String(e.end) > t.end) t.end = String(e.end); }
    }
    return [...trips.values()].sort((a, b) => a.start.localeCompare(b.start));
  }

  /**
   * Legs of one duty share its sign on, so they group exactly as the Unified Converter's own
   * picker groups them (app.js `duties`). Returns [{start, idx: [leg indexes]}].
   */
  function dutyGroups(legs) {
    const out = [];
    (legs || []).forEach((leg, i) => {
      const last = out[out.length - 1];
      if (last && last.start === leg.dutyStart) last.idx.push(i);
      else out.push({ start: leg.dutyStart, idx: [i] });
    });
    return out;
  }

  /**
   * What changed since the last save of this trip. Ported from the app's own app/changes.js
   * (`snapshot`, `diffLegs`) so the saver marks the same flights the app marks.
   */
  const CHANGE_FIELDS = ['on', 'std', 'sta', 'off', 'dh', 'tail'];

  /** The parts of a leg that matter for comparing; this is what goes into state next to the fingerprint. */
  const legSnapshot = legs => (legs || []).map(l => ({
    flight: l.flight, dep: l.dep, arr: l.arr, dh: !!l.dh, tail: l.tail || '',
    on: l.on ?? null, std: l.std, sta: l.sta, off: l.off ?? null,
  }));

  /**
   * Compare two snapshots. Legs are matched on flight + DEP + ARR (nearest STD if a flight repeats).
   * Returns {legs: [{status: 'same'|'changed'|'new', was: {field: old value}, movedDay}], removed: [old legs]}
   * with `legs` in the order of `current`. movedDay = the UTC STD date moved, so the calendar event
   * gets a new UID and the old one has to be deleted by hand.
   */
  function diffLegs(previous, current) {
    const unused = previous.map((l, i) => i);
    const legs = current.map(l => {
      let best = -1;
      for (const j of unused) {
        const p = previous[j];
        if (p.flight !== l.flight || p.dep !== l.dep || p.arr !== l.arr) continue;
        if (best < 0 || Math.abs(p.std - l.std) < Math.abs(previous[best].std - l.std)) best = j;
      }
      if (best < 0) return { status: 'new', was: {}, movedDay: false };
      unused.splice(unused.indexOf(best), 1);
      const p = previous[best], was = {};
      for (const f of CHANGE_FIELDS) if (p[f] !== l[f]) was[f] = p[f];
      return { status: Object.keys(was).length ? 'changed' : 'same', was, movedDay: Math.floor(p.std / 1440) !== Math.floor(l.std / 1440) };
    });
    return { legs, removed: unused.map(j => previous[j]) };
  }

  /**
   * v3.3 — a snapshot of the trip taken straight from eCrew's UTC model, before any PDF or
   * conversion work. Plain strings exactly as eCrew gives them, so two runs can be compared
   * cheaply and without unit guesses. Kept in state as `msnap` beside the fingerprint.
   */
  const modelSnapshot = sectors => (sectors || []).filter(isLeg).map(s => ({
    flight: tr(s.Flight), dep: tr(s.Departure), arr: tr(s.Arrival), dh: tr(s.DHD) !== '',
    tail: tr(s.Tail), std: tr(s.Std), sta: tr(s.Sta), depDay: tr(s.DepDay),
    on: tr(s.Dutybeg), off: tr(s.Dutyend), atd: tr(s.Atd), ata: tr(s.Ata),
  }));

  /**
   * v3.5 - atd / ata are deliberately absent: actual times replacing estimated ones are not a change
   * (user, 2026-11-29). They are still stored in the snapshot above, so a run can SAY that is all
   * that moved, and so the F test has them.
   */
  const MSNAP_FIELDS = ['flight', 'dep', 'arr', 'dh', 'tail', 'std', 'sta', 'depDay', 'on', 'off'];

  /**
   * v3.6 — what makes a revision worth saving (user, 2026-11-29):
   *   "The goal of saving revisions is to look for changes to flights, route or significant change
   *    to scheduled flight times (>=5hrs). Changes in aircraft or crew or minor STD/STA changes
   *    should not drive a change."
   * So: the flights themselves, the route, whether a leg is a deadhead, and a scheduled STD or STA
   * moving by five hours or more. A tail swap, a crew change, a sign on / sign off move and any
   * smaller retime are not changes. (Actual times are not either - see MSNAP_FIELDS.)
   * Returns '' when nothing worth saving moved, otherwise a short reason for the run log.
   */
  const SIG_MINUTES = 5 * 60;
  const hhmmMin = v => { const m = /^(\d{1,2})(\d{2})$/.exec(tr(v)); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const hoursOf = m => `${Math.floor(m / 60)}:${pad2(m % 60)}`;

  /** A leg's STD in absolute minutes, and its STA carried past midnight when the arrival wraps. */
  function legTimes(l) {
    const std = hhmmMin(l.std), sta = hhmmMin(l.sta);
    if (std == null) return null;
    const stdAbs = (Number(l.depDay) || 0) * 1440 + std;
    return { std: stdAbs, sta: sta == null ? null : stdAbs + ((sta - std + 1440) % 1440) };
  }

  function significantChange(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) return 'nothing to compare with';
    if (a.length !== b.length) return `${a.length} flight${a.length === 1 ? '' : 's'} before, ${b.length} now`;
    for (let i = 0; i < a.length; i++) {                                  // the trip's shape first
      const x = a[i], y = b[i];
      if (x.flight !== y.flight) return `flight ${x.flight || '-'} \u2192 ${y.flight || '-'}`;
      if (x.dep !== y.dep || x.arr !== y.arr) return `${y.flight} ${x.dep}-${x.arr} \u2192 ${y.dep}-${y.arr}`;
      if (x.dh !== y.dh) return `${y.flight} ${y.dh ? 'became a deadhead' : 'is no longer a deadhead'}`;
    }
    for (let i = 0; i < a.length; i++) {                                  // then a big enough retime
      const x = legTimes(a[i]), y = legTimes(b[i]);
      if (!x || !y) continue;
      for (const f of ['std', 'sta']) {
        if (x[f] == null || y[f] == null) continue;
        const d = Math.abs(y[f] - x[f]);
        if (d >= SIG_MINUTES) return `${b[i].flight} ${f.toUpperCase()} moved ${hoursOf(d)}`;
      }
    }
    return '';
  }

  /**
   * Of the changes worth saving, which ones can the month's roster NOT see for itself? Its
   * fingerprint blanks every clock value on a flight row, so a retime is invisible there; and the
   * report does not mark deadheads. A new or vanished flight, a different flight number and a
   * route change are all plainly in its text. Only these force the roster save.
   */
  function hiddenFromRoster(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i].dh !== b[i].dh) return true;
      const x = legTimes(a[i]), y = legTimes(b[i]);
      if (!x || !y) continue;
      for (const f of ['std', 'sta']) if (x[f] != null && y[f] != null && Math.abs(y[f] - x[f]) >= SIG_MINUTES) return true;
    }
    return false;
  }

  /** Did only the actual times move between two snapshots? For the run log, not for deciding. */
  function actualsMoved(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.some((x, i) => x.atd !== b[i].atd || x.ata !== b[i].ata);
  }

  /** Same trip, flight for flight? Used to confirm a change is not one already saved. */
  function sameTrip(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false;
    return a.every((x, i) => MSNAP_FIELDS.every(f => x[f] === b[i][f]));
  }

  /**
   * v3.3 — the highest revision of this pairing that is ALREADY on disk, whoever saved it.
   * A file saved by hand (eCrew's own print, another device) is invisible to state, so without
   * this the saver would hand out a letter that already exists. names: file names as found in
   * the destination folders, with or without extension.
   */
  function rankFloorFromNames(key, tag, names, below) {
    const head = 'Pairing ' + (tag ? tag + ' ' : '') + 'UTC ' + key;
    const cap = (typeof below === 'number') ? below : Infinity;
    let floor = -1;
    for (const raw of names || []) {
      const m = /^(.*?)(?:\.[A-Za-z0-9]+)?$/.exec(String(raw).trim());
      const base = (m ? m[1] : String(raw)).trim();
      if (base.indexOf(head) !== 0) continue;
      const rest = base.slice(head.length).trim();
      if (/ part$/.test(rest)) continue;
      const r = pairingRank(rest);
      if (r != null && r < cap && r > floor) floor = r;
    }
    return floor;
  }

  /**
   * v3.21 — F is terminal (CJ, 18 Dec 2026): nothing ever follows it and only ONE F exists per
   * pairing. Where a Claude-based action creates a second F, the original is demoted to the next
   * available letter in the regular series — the highest primary on disk plus one, so a trip at
   * 'a b c d e g h i F' demotes its F to 'j' — and the new file becomes F.
   *
   * THE SAVER CANNOT PERFORM A DEMOTION. It renders names and uploads; the Studio pulls and the
   * File Mover files. So the marker below is a WORK ORDER, not an action: state holds the intent,
   * names.json holds the fact. Until the Studio's pull script is updated, names.json is never
   * written, the confirmation leg is dead, and a demotion can be confirmed only by hand.
   */
  const demotionTarget = (key, tag, names) => {
    const primary = rankFloorFromNames(key, tag, names, 100);           // highest BELOW F
    return Math.min(Math.floor(primary < 0 ? 0 : primary) + 1, PAIRING_LETTERS.length);
  };
  const openDemotion = (rec, toRank, outputs, now) => ({ ...(rec || {}),
    demoting: { from: 100, to: toRank, outputs: outputs.slice(), at: now } });
  const clearDemotion = (rec, now) => { const o = { ...(rec || {}) }; delete o.demoting; o.demotedAt = now; return o; };
  /**
   * Both name sets must be present: the old content at `to` AND the new content at F. Absence of
   * the old F name is NOT confirmation — a rename that moved the file and a rename that lost it
   * look identical from the F side alone.
   *
   * `outputs` is recorded at open time on purpose. icsOff is on, so a demotion today touches four
   * files, not five; recording what actually went out means re-enabling ICS later does not
   * retroactively make an old demotion look incomplete.
   */
  const demotionSatisfied = (key, tag, d, names) => {
    const bare = n => String(n).replace(/\.[A-Za-z0-9]+$/, '').trim();
    const have = new Set((names || []).map(bare));
    const want = [];
    for (const rank of [d.to, d.from]) {
      const sfx = pairingSuffix(rank), pn = pairingFileNames(key, sfx, tag);
      // NB the converter outputs carry NO OT/TFDO tag where the pairing PDFs do, and
      // outputFileNames takes the whole stem rather than (key, suffix, tag).
      const on = outputFileNames(key + sfx);
      for (const kind of d.outputs) want.push(bare(kind === 'utc' ? pn.utc : kind === 'lcl' ? pn.lcl : on[kind]));
    }
    const missing = want.filter(n => n && !have.has(n));
    return { ok: missing.length === 0, missing, want };
  };

  /** The highest letter already on disk for a roster base ('Roster UTC 17NOV26'); '' if only the bare name. */
  function rosterLetterFloor(base, names) {
    let best = null;
    for (const raw of names || []) {
      const m = /^(.*?)(?:\.[A-Za-z0-9]+)?$/.exec(String(raw).trim());
      const nm = (m ? m[1] : String(raw)).trim();
      if (nm.indexOf(base) !== 0) continue;
      const rest = nm.slice(base.length).trim();
      if (rest === '') { if (best === null) best = ''; continue; }
      if (/^[a-z]$/.test(rest) && (best === null || best === '' || rest > best)) best = rest;
    }
    return best;
  }

  // ================================================================ PDF (pure)

  // Characters outside Latin-1 that WinAnsi can show; anything else becomes "?".
  const WIN = { '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '…': 0x85, '€': 0x80 };
  function pdfText(s) {
    let o = '';
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (WIN[ch]) c = WIN[ch];
      else if (c === 0xA0) c = 0x20;
      else if (c < 0x20 || (c > 0x7E && c < 0xA1) || c > 0xFF) c = 0x3F;
      const k = String.fromCharCode(c);
      o += (k === '\\' || k === '(' || k === ')') ? '\\' + k : k;
    }
    return o;
  }
  const f2 = n => (Math.round(n * 100) / 100).toString();

  /**
   * A minimal PDF: pages of text (Helvetica / Helvetica-Bold) and thin rules.
   * pages: [{texts: [{x, y, size, bold, str}], rules: [{x1, x2, y}]}], coordinates in points from the bottom left.
   * Returns a Uint8Array.
   */
  function makePdf(pages, meta = {}, W = 595.28, H = 841.89) {
    const objs = [];                                    // 1-based object bodies
    const add = body => { objs.push(body); return objs.length; };
    const catalog = add(''), pagesObj = add('');
    const fReg = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const fBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = [];
    for (const p of pages) {
      let s = '';
      if (p.rules && p.rules.length) {
        s += '0.82 G 0.4 w\n';
        for (const r of p.rules) s += `${f2(r.x1)} ${f2(r.y)} m ${f2(r.x2)} ${f2(r.y)} l S\n`;
      }
      s += '0 g\n';
      for (const t of p.texts) s += `BT /${t.bold ? 'F2' : 'F1'} ${f2(t.size)} Tf ${f2(t.x)} ${f2(t.y)} Td (${pdfText(t.str)}) Tj ET\n`;
      const content = add(`<< /Length ${s.length} >>\nstream\n${s}endstream`);
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${f2(W)} ${f2(H)}] /Resources << /Font << /F1 ${fReg} 0 R /F2 ${fBold} 0 R >> >> /Contents ${content} 0 R >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
    const info = add(`<< /Title (${pdfText(meta.title || '')}) /Producer (eCrew Pairing Saver) /Creator (eCrew Pairing Saver) >>`);

    let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
    const offs = [];
    objs.forEach((b, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xFF;
    return bytes;
  }

  /**
   * Lay the text of a pairing details page out on A4 portrait pages, keeping every item's
   * left edge (the Unified Converter reads columns from the header's x positions).
   * items: [{x, y, size, bold, str}] in page pixels (top left origin). width: the page's content width in pixels.
   * Returns pages for makePdf().
   */
  /**
   * Helvetica / Helvetica-Bold advance widths, ASCII 32-126, per 1000 units (from the AFMs).
   * Needed because the PDF must keep eCrew's column x positions while guaranteeing that no
   * cell's text reaches the next column - see the size cap in layoutDetails.
   */
  const HELV_W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
    556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,
    667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
    278,278,278,469,556,333,
    556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,
    334,260,334,584];
  const HELV_B = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,
    556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,
    722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
    333,278,333,584,556,333,
    556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,
    389,280,389,584];
  /** Width of s at size 1, in points. */
  function strWidth(s, bold) {
    const T = bold ? HELV_B : HELV_W;
    let w = 0;
    for (const ch of String(s)) { const c = ch.codePointAt(0); w += (c >= 32 && c <= 126) ? T[c - 32] : 556; }
    return w / 1000;
  }

  function layoutDetails(items, width, opts = {}) {
    const W = 595.28, H = 841.89, M = 28, TOP = 62, BOTTOM = 30;
    // The page shows merged cells twice (an overlay over the grid): keep one of each.
    const list = [];
    for (const it of [...items].sort((a, b) => (a.size || 12) - (b.size || 12))) {      // keep the grid's own (smaller) copy
      if (!it.str) continue;
      if (list.some(o => o.str === it.str && Math.abs(o.x - it.x) <= 3 && Math.abs(o.y - it.y) <= 3)) continue;
      list.push(it);
    }
    list.sort((a, b) => a.y - b.y || a.x - b.x);
    const scale = Math.min(0.75, (W - 2 * M) / Math.max(width, 1));
    const perPage = (H - TOP - BOTTOM) / scale;                          // pixels of content per page
    // Rows: items within 8px of the row's first item stay together (two-line headers are separate rows).
    const rows = [];
    for (const it of list) {
      const r = rows[rows.length - 1];
      if (r && it.y - r.y <= 8) r.items.push(it); else rows.push({ y: it.y, items: [it] });
    }
    // v3.7 - the page's own font size is not trusted. eCrew's grid keeps its column widths in
    // pixels when the browser raises the rendered text size (a minimum-font-size or text-size
    // setting, as happened on 8 Dec 2026: every content size on the details page collapsed to a
    // single larger one), so the cells overflow sideways while the columns stay put. The x
    // positions are what every downstream reader keys on - , and the Unified
    // Converter reading columns off the header - and once a cell's glyphs reach the next column
    // the fields fuse into one token and a leg stops being a leg. So cap the content size at the
    // largest that still leaves clear space between neighbours on every row. Never enlarges, and
    // the floor keeps a pathological page legible rather than microscopic.
    const MIN_SIZE = 5, COL_GAP = 0.7;
    let sizeCap = Infinity;
    for (const r of rows) {
      const its = [...r.items].sort((a, b) => a.x - b.x);
      for (let i = 0; i < its.length - 1; i++) {
        const gap = (its[i + 1].x - its[i].x) * scale;              // points between the two left edges
        const w = strWidth(its[i].str, !!its[i].bold);              // width of the left item at size 1
        if (w <= 0 || gap <= 0) continue;                           // nothing to fit, or already overlapping
        // Clear space, not just fit: pdftotext -layout starts a new column only past
        // COL_GAP x the font size (its own -colspacing default), so the cell's glyphs must
        // stop that much short of the next column's left edge.
        if (gap / (w + COL_GAP) < sizeCap) sizeCap = gap / (w + COL_GAP);
      }
    }
    sizeCap = Math.max(sizeCap, MIN_SIZE);

    const pages = [];
    let page = null, startY = 0;
    for (const r of rows) {
      if (!page || r.y + 20 - startY > perPage) {
        page = { texts: [], rules: [] };
        pages.push(page);
        startY = r.y - 4;
      }
      for (const it of r.items) {
        const size = Math.min((it.size || 12) * scale, sizeCap);
        page.texts.push({ x: M + it.x * scale, y: H - TOP - (it.y - startY) * scale - size * 0.9, size, bold: !!it.bold, str: it.str });
      }
    }
    if (!pages.length) pages.push({ texts: [], rules: [] });
    pages.forEach((p, i) => {
      p.texts.unshift({ x: M, y: H - 34, size: 11, bold: true, str: opts.title || '' });
      p.texts.unshift({ x: M, y: H - 47, size: 8, bold: false, str: opts.subtitle || '' });
      p.rules.push({ x1: M, x2: W - M, y: H - 53 });
      p.texts.push({ x: M, y: 16, size: 7, bold: false, str: (opts.footer || '') + `   Page ${i + 1} of ${pages.length}` });
    });
    return pages;
  }

  // ================================================================ drop box client (pure; `ask` talks to the upload helper)

  /**
   * ask(op, args) -> Promise. Ops answered by the helper userscript, which alone holds the GitHub token:
   *   status -> {configured, repo}    get {path} -> {text|null, sha}    put {path, b64, message, sha?} -> {sha}
   * Layout in the repository: state.json, and inbox/<run id>/downloads/<file> or inbox/<run id>/claude-inbound/<file>.
   */
  /**
   * v3.8 (CJ, 14 Dec 2026): days (UTC, YYYY-MM-DD) where eCrew's current schedule (resource A) differs from the
   * published one (PUB), i.e. changes not yet acknowledged. Read only: compares what My Schedule already loaded.
   * Returns null when the period has no published events to compare against (then nothing is boxed).
   */
  function unackDays(events, fromIso, toIso) {
    const by = { A: new Map(), PUB: new Map() };
    let pub = 0;
    const dayOf = v => { const m = /(\d{4})-(\d\d)-(\d\d)/.exec(String(v)); if (m) return m[0]; const d = new Date(v); return isNaN(d) ? null : d.toISOString().slice(0, 10); };
    for (const e of events || []) {
      if (!by[e.resource]) continue;
      if (e.resource === 'PUB') pub++;
      const a = dayOf(e.start), b = dayOf(e.end) || a;
      if (!a) continue;
      const sig = [String(e.text || '').replace(/\s+/g, ' ').trim(), String(e.start), String(e.end)].join('|');
      for (let t = Date.parse(a + 'T00:00:00Z'), n = 0; t <= Date.parse(b + 'T00:00:00Z') && n < 40; t += 864e5, n++) {
        const d = new Date(t).toISOString().slice(0, 10);
        if (d < fromIso || d > toIso) continue;
        const m = by[e.resource]; if (!m.has(d)) m.set(d, []); m.get(d).push(sig);
      }
    }
    if (!pub) return null;
    const out = [];
    for (const d of new Set([...by.A.keys(), ...by.PUB.keys()])) {
      if ((by.A.get(d) || []).sort().join('\n') !== (by.PUB.get(d) || []).sort().join('\n')) out.push(d);
    }
    return out.sort();
  }
  /** The current-schedule events with no identical published twin: the duties to outline. */
  function unackItems(events) {
    const sig = e => [String(e.text || '').replace(/\s+/g, ' ').trim(), String(e.start), String(e.end)].join('|');
    const pub = new Set((events || []).filter(e => e.resource === 'PUB').map(sig));
    if (!pub.size) return null;
    return (events || []).filter(e => e.resource === 'A' && !pub.has(sig(e)))
      .map(e => ({ start: String(e.start), end: String(e.end), text: String(e.text || '').split(/\r?\n/)[0].trim() }));
  }
  /** Which fields eCrew's events carry, with a few example values (to look for an explicit "not acknowledged" flag). */
  function eventShape(events) {
    const keys = {};
    for (const e of events || []) for (const [k, v] of Object.entries(e)) {
      if (typeof v === 'object' && v !== null) continue;
      const vs = keys[k] || (keys[k] = []);
      const sv = String(v).slice(0, 24);
      if (vs.length < 6 && !vs.includes(sv)) vs.push(sv);
    }
    return keys;
  }

  function makeDrop(ask, runId) {
    const b64utf8 = str => { const b = new TextEncoder().encode(str); let o = ''; for (let i = 0; i < b.length; i += 0x8000) o += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(o); };
    let stateSha = null;
    return {
      path: (file, inbound) => `inbox/${runId}/${inbound ? 'claude-inbound' : 'downloads'}/${file}`,
      async put(file, b64, inbound) { await ask('put', { path: this.path(file, inbound), b64, message: `Pairing Saver: ${file}` }); return file; },
      async loadState() {
        const r = await ask('get', { path: 'state.json' });
        stateSha = r.sha || null;
        if (!r.text) return null;
        try { return JSON.parse(r.text); } catch (e) { return null; }
      },
      /**
       * v3.19: write only if the shared record has not moved since loadState() took the sha.
       * Returns false on a conflict instead of retrying, so a caller holding a *decision* (a reserved
       * rank) can recompute it rather than have the write forced through underneath it.
       */
      async trySaveState(st) {
        const b = { path: 'state.json', b64: b64utf8(JSON.stringify(st, null, 1)), message: 'Pairing Saver: state' };
        try { stateSha = (await ask('put', { ...b, sha: stateSha })).sha; return true; }
        catch (e) {
          if (e && e.status && e.status !== 409 && e.status !== 422) throw e;
          return false;
        }
      },
      async saveState(st, merge) {
        const bodyOf = s => ({ path: 'state.json', b64: b64utf8(JSON.stringify(s, null, 1)), message: 'Pairing Saver: state' });
        try { stateSha = (await ask('put', { ...bodyOf(st), sha: stateSha })).sha; return st; }
        catch (e) {
          // v3.18: only a conflict may be retried. Anything else (401, 403, rate limit, network) must NOT
          // be answered by overwriting, which is what the old blind rewrite did.
          if (e && e.status && e.status !== 409 && e.status !== 422) throw e;
          const r = await ask('get', { path: 'state.json' });
          let remote = null; try { remote = r.text ? JSON.parse(r.text) : null; } catch (x) { remote = null; }
          const merged = (remote && merge) ? merge(remote, st) : st;     // keep the other device's records
          stateSha = r.sha || null;
          stateSha = (await ask('put', { ...bodyOf(merged), sha: stateSha })).sha;
          return merged;                                                 // the caller MUST adopt this
        }
      },
    };
  }
  /**
   * v3.18: merge two saved states PER KEY, so two devices saving different trips no longer wipe each
   * other. Each pairing / roster record is taken from whichever side holds the later `at`; a key present
   * on one side only is kept. Shared settings (icsOff), `unack` and `lastRun` follow the state with the
   * later `savedAt`, and an icsOff that the newer state has deleted stays deleted.
   */
  const mergeState = (remote, local) => {
    if (!remote) return local || null;
    if (!local) return remote;
    const pick = (a, b) => (((b && b.at) || 0) > ((a && a.at) || 0) ? b : a);
    const byKey = (ra, la) => { const o = { ...(ra || {}) }; for (const [k, v] of Object.entries(la || {})) o[k] = pick(o[k], v); return o; };
    /**
     * v3.21 — the demotion marker must survive this merge, in both directions.
     *
     * byKey takes the winning record WHOLE, so a device that saves while another is mid-demotion
     * wins the key by `at` and the marker vanishes, leaving a half-rename on disk with nothing
     * pointing at it. icsOff's rule (newer side wins, deletes included) is the wrong model: a save
     * that knows nothing about a demotion must not clear it. A plain sticky re-attach is wrong too
     * — it resurrects a marker a device legitimately cleared, from a stale peer. So the CLAIM and
     * the CLEAR each carry a time and the later one wins.
     */
    const byPairing = (ra, la) => {
      const o = { ...(ra || {}) };
      for (const [k, v] of Object.entries(la || {})) {
        const a = o[k], b = v, w = { ...pick(a, b) };
        const claim = [a && a.demoting, b && b.demoting].filter(Boolean)
          .sort((x, y) => (y.at || 0) - (x.at || 0))[0] || null;
        const clear = Math.max((a && a.demotedAt) || 0, (b && b.demotedAt) || 0);
        if (claim && clear < (claim.at || 0)) w.demoting = claim; else delete w.demoting;
        if (clear) w.demotedAt = clear; else delete w.demotedAt;
        o[k] = w;
      }
      return o;
    };
    const newer = ((remote.savedAt || 0) >= (local.savedAt || 0)) ? remote : local;
    const older = newer === remote ? local : remote;
    const out = { ...older, ...newer,
      pairings: byPairing(remote.pairings, local.pairings),
      rosters:  byKey(remote.rosters,  local.rosters),
      savedAt:  Math.max(remote.savedAt || 0, local.savedAt || 0) };
    if (!('icsOff' in newer)) delete out.icsOff;                        // a delete on the newer side wins
    return out;
  };

  /** The newer of two saved states (by savedAt); either may be null. */
  const newerState = (a, b) => [a, b].filter(Boolean).sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0))[0] || null;
  const runIdOf = d => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);      // 20261113-181500

  /**
   * v3.23 - may the payroll XLSX be left out of this save? Only when the WHOLE trip's paid legs
   * are byte-identical to the ones behind the extract already in Claude Inbound. `payfp` is the
   * hash of the converter's own CSV, which is gateway-free, so a trip that changed only in its
   * gateway travel answers true here while the ICS and the two PDFs are still written: toICS keeps
   * gateways, toCSV and payrollRows drop them. A part selection always writes, because the ticks
   * are a deliberate pick and the file is named "part". A record from before 3.23 carries no payfp
   * and so never suppresses anything.
   */
  const paidUnchanged = (last, payfp, partial) => !!(payfp && !partial && last && last.payfp && last.payfp === payfp);

  const api = { paidUnchanged, unackDays, unackItems, eventShape, makeDrop, newerState, mergeState, runIdOf, bidMonth, bidMonthOf, shiftBidMonth, nextPairing, pairingFileNames, nextRoster, rosterFileNames, rosterFingerprint, rosterFingerprintV1,
    pairingInfo, rosterDayKey, savedKeyFor, hash, pairingSuffix, pairingRank, tripsOf, dutyGroups, legSnapshot, diffLegs, modelSnapshot, sameTrip, actualsMoved, significantChange, hiddenFromRoster, legTimes, rosterLine, rankFloorFromNames, rosterLetterFloor, demotionTarget, openDemotion, clearDemotion, demotionSatisfied, keyIso, tagOf, outputFileNames, makePdf, layoutDetails, pdfText, isRestRow, isRestText, MONTHS, converter: typeof PSConv !== 'undefined' ? PSConv : null };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ================================================================ browser

  if (window.top !== window) return;                    // dashboard only, not its frames
  const VERSION = '3.26';

  // Which INSTALL wrote this file. The saver runs on more than one device and the revision
  // letters collide because neither instance can see the other's saves (payroll-script-bugs
  // fault 16). A tag in the footer makes "which device saved this" answerable from the PDF
  // itself instead of by forensics on font sizes. Random per browser profile, stored once;
  // no device identity is read, and it degrades to "----" wherever localStorage is absent
  // (node, where tools/test-actuals.cjs requires this file).
  function deviceTag() {
    try {
      const K = 'ps-device-tag';
      let t = localStorage.getItem(K);
      if (!t) { t = Math.random().toString(36).slice(2, 6).toUpperCase(); localStorage.setItem(K, t); }
      return t;
    } catch (e) { return '----'; }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const todayParts = () => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; };

  // ---- state: IndexedDB (eCrew's logout wipes localStorage), mirrored to localStorage.
  const STORE = 'pairing-saver.v1';
  const EMPTY = () => ({ pairings: {}, rosters: {} });
  const idb = () => new Promise((res, rej) => {
    const r = indexedDB.open('pairing-saver', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  async function loadState() {
    let a = null, b = null;
    try { const db = await idb(); a = await new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get('state'); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); }); db.close(); } catch (e) { }
    try { b = JSON.parse(localStorage.getItem(STORE)); } catch (e) { }
    const s = [a, b].filter(Boolean).sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0))[0] || EMPTY();
    s.pairings = s.pairings || {}; s.rosters = s.rosters || {};
    return s;
  }
  async function saveState(s) {
    s.savedAt = Date.now();
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) { }
    try { const db = await idb(); await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(s, 'state'); t.oncomplete = res; t.onerror = () => rej(t.error); }); db.close(); } catch (e) { }
  }

  // ---- upload helper (the companion userscript). It runs outside the page, so it can reach GitHub although
  // eCrew's own rules stop this page from contacting any other site. Messages are JSON strings in DOM events.
  const pending = new Map();
  let reqNo = 0;
  document.addEventListener('ps-bridge-res', e => {
    let m; try { m = JSON.parse(e.detail); } catch (x) { return; }
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.res(m.data);
    else { const err = new Error(m.error || 'upload helper error'); if (m.status) err.status = m.status; p.rej(err); }
  });
  const askHelper = (op, args = {}, timeout = 180000) => new Promise((res, rej) => {
    const id = 'r' + (++reqNo) + '-' + Date.now();
    pending.set(id, { res, rej });
    setTimeout(() => { if (pending.delete(id)) rej(new Error('The upload helper did not answer.')); }, timeout);
    document.dispatchEvent(new CustomEvent('ps-bridge-req', { detail: JSON.stringify({ id, op, ...args }) }));
  });
  const helperStatus = async () => { try { return await askHelper('status', {}, 1500); } catch (e) { return null; } };
  const blobB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

  // ---- save folder (optional). Some browsers ask where to put every download (the one inside the Claude
  // desktop app does). After "Save folder…" is used once, files are written straight into that folder instead:
  // no download, no dialog. The folder is remembered in IndexedDB.
  const kv = async (mode, fn) => { const db = await idb(); try { return await new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); } finally { db.close(); } };
  async function saveFolder() {
    try {
      const h = await kv('readonly', s => s.get('dir'));
      if (!h || !h.queryPermission) return null;
      let p = await h.queryPermission({ mode: 'readwrite' });
      if (p !== 'granted') { try { p = await h.requestPermission({ mode: 'readwrite' }); } catch (e) { } }
      return p === 'granted' ? h : null;
    } catch (e) { return null; }
  }
  async function chooseFolder() {                                        // must be called from a tap / click
    if (!window.showDirectoryPicker) throw new Error('This browser cannot save into a folder; it will use downloads.');
    const h = await window.showDirectoryPicker({ id: 'pairing-saver', mode: 'readwrite', startIn: 'downloads' });
    await kv('readwrite', s => s.put(h, 'dir'));
    return h.name;
  }
  /** Write into the folder (or a subfolder path of it); an existing file is never replaced (the new one gets " 2", " 3" ...). */
  async function writeInto(dir, blob, file, sub) {
    for (const part of sub || []) dir = await dir.getDirectoryHandle(part, { create: true });
    const dot = file.lastIndexOf('.'), stem = file.slice(0, dot), ext = file.slice(dot);
    let n = file;
    for (let i = 2; i < 50; i++) {
      try { await dir.getFileHandle(n); n = `${stem} ${i}${ext}`; } catch (e) { if (e && e.name === 'NotFoundError') break; throw e; }
    }
    const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
    await w.write(blob); await w.close();
    return n;
  }
  // Where the converter's outputs go inside the save folder (iCloud Drive > Downloads): user, 2026-11-13.
  const INBOUND = ['Work', 'Rostering', 'Claude Inbound'];

  // ---- eCrew access (read-only)
  const ALLOWED = ['/eCrew/CrewSchedule/Retrieve', '/eCrew/CrewSchedule/SchedulerEvents', '/eCrew/CrewSchedule/RetrieveFLT1', '/eCrew/Reports/RunReport'];

  const schedFrame = () => {
    const fr = [...document.querySelectorAll('iframe')].find(f => { try { return /\/eCrew\/CrewSchedule/i.test(f.contentWindow.location.pathname); } catch (e) { return false; } });
    const w = fr ? fr.contentWindow : null;
    return w && w.callUrlAsync && w.webix && w.$$ && w.$$('scheduler') ? w : null;
  };

  /** Crew Schedule > My Schedule, through the site's own menu call. */
  async function openMySchedule() {
    let f = schedFrame();
    if (f) return f;
    if (typeof window.MenuCall !== 'function') throw new Error('The eCrew menu is not ready. Reload the Dashboard page.');
    window.MenuCall('A1');
    for (let i = 0; i < 60; i++) { await sleep(500); f = schedFrame(); if (f) { await sleep(800); return f; } }
    throw new Error('My Schedule did not open.');
  }

  const frameScript = f => [...f.document.scripts].map(s => s.text).join('\n');
  const tokens = f => {
    const txt = frameScript(f);
    const h = /headers\["([0-9a-f]{64,})"\]="([0-9a-f]{64,})"/.exec(txt);
    const k = /Key:"([0-9a-f]{64,})",Data:JSON\.stringify\(data\)/.exec(txt);
    return { header: h ? [h[1], h[2]] : null, key: k ? k[1] : null };
  };

  function call(f, url, params, header) {
    if (!ALLOWED.includes(url)) throw new Error('blocked: ' + url);
    return new Promise((res, rej) => {
      const id = header ? f.webix.attachEvent('onBeforeAjax', (mode, u, d, r, headers) => { if (u.indexOf(url) >= 0) headers[header[0]] = header[1]; }) : null;
      f.callUrlAsync(url, params, 'post',
        r => { if (id) f.webix.detachEvent(id); res(r.text()); },
        e => { if (id) f.webix.detachEvent(id); rej(new Error((e && e.status) + ' ' + ((e && e.responseText) || '').slice(0, 200))); },
        null, null);
    });
  }

  /** The schedule for a period, in UTC, exactly as My Schedule loads it. */
  async function scheduleFor(f, fromIso, toIso) {
    const tk = tokens(f);
    if (!tk.key) throw new Error('Could not read the My Schedule page (it may have changed).');
    const data = { FromDate: fromIso, ToDate: toIso, Timesin: '2', CrewIDS: '', PeriodSelect: true };
    const r1 = await call(f, '/eCrew/CrewSchedule/Retrieve', { Key: tk.key, Data: JSON.stringify(data) });
    if (/<\/?html/i.test(r1)) throw new Error('eCrew asked for a new login.');
    const r2 = await call(f, '/eCrew/CrewSchedule/SchedulerEvents', { Data: r1 }, tk.header);
    return JSON.parse(r2);
  }

  /** Show the period on My Schedule too, so the screen follows the run (cosmetic; failures are ignored). */
  function showPeriod(f, bid) {
    try {
      const p = f.$$('period');
      const d = x => new Date(x.y, x.m - 1, x.d);
      if (p && p.setValue) { p.setValue({ start: d(bid.from), end: d(bid.to) }); }
    } catch (e) { }
  }

  // ---- roster: run the report in a hidden frame, wait for the document, export pdf + txt.
  async function rosterExport(f, from, to, timesIn) {
    const url = await call(f, '/eCrew/Reports/RunReport', { ReportToshow: 'CrewSchedule', DateFrom: from, DateTo: to, TimesIn: timesIn }, tokens(f).header);
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0';
    fr.src = new URL(url, f.location.href).href;
    document.body.appendChild(fr);
    try {
      let rp = null, g = null;
      for (let i = 0; i < 120; i++) {
        await sleep(1000);
        try {
          g = fr.contentWindow;
          const el = g.document.querySelector('.dxrd-preview');
          if (el && g.ko) { rp = g.ko.dataFor(el).reportPreview; if (rp._currentDocumentId() && !g.ko.unwrap(rp.documentBuilding)) break; }
        } catch (e) { }
      }
      if (!rp || !rp._currentDocumentId()) throw new Error('The roster report did not finish loading.');
      const exp = fmt => 'WebDocumentViewerInvoke?actionKey=exportTo&arg=' + encodeURIComponent(JSON.stringify(
        { documentId: rp._currentDocumentId(), exportOptions: null, format: fmt, inlineResult: true, editingFieldValues: [] }));
      const pdf = await (await g.fetch(exp('pdf'), { credentials: 'include' })).blob();
      const text = await (await g.fetch(exp('txt'), { credentials: 'include' })).text();
      if (pdf.type !== 'application/pdf') throw new Error('eCrew did not return a PDF.');
      return { pdf, text };
    } finally { fr.remove(); }
  }

  // ---- pairing details: open the page in a hidden frame and read it.
  // TimesIn for RetrieveFLT1 / OKDetails tm=: 0 = UTC, 2 = local station.
  const flt1Params = (t, tm) => ({ DutyNo: t.croute, DutyDay: t.cday, RouteVer: String(t.ver), Published: t.pub ? 1 : 0, TimesIn: String(tm) });

  async function openDetails(f, url) {
    const fr = document.createElement('iframe');
    fr.style.cssText = 'position:fixed;left:-20000px;top:0;width:1400px;height:3000px;border:0';
    fr.src = new URL(url, f.location.href).href;
    document.body.appendChild(fr);
    for (let i = 0; i < 80; i++) {
      await sleep(500);
      try {
        const g = fr.contentWindow;
        if (g.model && g.model.Sectors && g.$$ && g.$$('mainscr') && g.$$('OKdetailsGrid') && g.$$('OKdetailsGrid').count() >= g.model.Sectors.length) {
          try { g.SetHeights(9999); } catch (e) { }                      // show every row (as eCrew's own print does)
          await sleep(900);
          return { g, close: () => fr.remove() };
        }
      } catch (e) { }
    }
    fr.remove();
    throw new Error('The pairing details page did not load.');
  }

  /** Visible text of the details page with positions, plus the page's own time zone label. */
  function scrapeDetails(g) {
    const d = g.document, view = g.$$('mainscr').$view, root = view.getBoundingClientRect();
    const items = [];
    const w = d.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const str = n.nodeValue.replace(/\s+/g, ' ').trim();
      if (!str) continue;
      const cs = g.getComputedStyle(n.parentElement);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const r = d.createRange(); r.selectNodeContents(n);
      const q = [...r.getClientRects()].filter(x => x.width > 0 && x.height > 0);
      if (!q.length) continue;
      items.push({ x: q[0].left - root.left, y: q[0].top - root.top, size: parseFloat(cs.fontSize) || 12, bold: (parseInt(cs.fontWeight, 10) || 400) >= 600, str });
    }
    let zone = '';
    try { const b = g.$$('TimezoneBtn'); zone = tr(b.config.label || (b.getValue && b.getValue()) || ''); } catch (e) { }
    return { items, width: root.width, zone };
  }

  function detailsPdf(g, info, kind, name) {
    const s = scrapeDetails(g);
    // Refuse a page that is not what the file name will say.
    if (kind === 'UTC' && !/^UTC$/i.test(s.zone)) throw new Error(`Expected the UTC page, eCrew showed "${s.zone}".`);
    if (kind === 'LCL' && (/^UTC$/i.test(s.zone) || !s.zone)) throw new Error(`Expected the local-time page, eCrew showed "${s.zone}".`);
    const texts = s.items.map(i => i.str);
    for (const h of ['Flight', 'DEP', 'ARR', 'STD', 'STA']) if (!texts.includes(h)) throw new Error(`The details page has no "${h}" column.`);
    for (const fl of info.flights) if (!texts.includes(fl)) throw new Error(`Flight ${fl} is missing from the details page.`);
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z';
    const pages = layoutDetails(s.items, s.width, {
      title: info.caption,
      subtitle: (kind === 'UTC' ? 'All times UTC' : `All times local (${s.zone})`) + `     ${name}`,
      footer: `Saved from AIMS eCrew by Pairing Saver ${VERSION} on ${stamp} [${deviceTag()}]`,
    });
    // v3.25 - until now this function verified only the five column headers and every flight in
    // info.flights, i.e. the things that were already working: a dropped rest block passed silently,
    // which is #71 (CJ, 21 Dec: rest missing from the saver's PDF while present in a PDF he saved
    // from eCrew by hand). The model carries the rest rows (fixture, 22 Dec), so their absence from
    // the output is checkable here, and the two layers are worth separating because they have
    // different causes: `texts` is the SCRAPE, `pages` is what the layout kept.
    //   absent from both  -> the details page itself showed none: the grid or $view, not the layout
    //   in the scrape only -> layoutDetails dropped them (its one row-dropping filter is the
    //                         merged-cell overlay dedupe: same string within 3px in x and y)
    // WARNS, never throws, and the whole thing is wrapped: if rest really is absent today this must
    // not stop a save, and a fault in the check must never cost a pairing.
    let restWarning = null;
    try {
      if (info.restRows > 0) {
        const inScrape = texts.some(isRestText);
        const inPdf = pages.some(p => p.texts.some(t => isRestText(t.str)));
        const many = info.restRows === 1 ? '' : 's';
        if (!inScrape) restWarning = `${name}: ${info.restRows} rest row${many} in eCrew's own data, none on the details page — the grid or its view is dropping them, not the PDF layout (#71).`;
        else if (!inPdf) restWarning = `${name}: ${info.restRows} rest row${many} on the details page, none in the PDF — the layout is dropping them (#71).`;
      }
    } catch (e) { /* a check must never cost a save */ }
    return { blob: new Blob([makePdf(pages, { title: name })], { type: 'application/pdf' }), pages: pages.map(p => p.texts), restWarning };
  }

  // Browsers drop downloads that a page fires too close together. Safari needs well under a second;
  // the browser inside the Claude desktop app silently drops any download within about 10 s of the
  // one before (found 2026-11-13: 2 of 14 files arrived at 0.7 s, all arrived at 15 s).
  const DOWNLOAD_GAP = /\bClaude\//.test(navigator.userAgent) ? 15000 : 700;
  let lastDownload = 0;
  async function download(blob, name) {
    const wait = lastDownload + DOWNLOAD_GAP - Date.now();
    if (wait > 0) await sleep(wait);
    lastDownload = Date.now();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
  }

  // ================================================================ the run

  let running = null, stopping = false, pickAbort = null;
  const listeners = [];
  const emit = (kind, msg) => { for (const l of listeners) { try { l(kind, msg); } catch (e) { } } };

  /**
   * One complete pass. opts.dryRun: look and report, save nothing and remember nothing.
   * opts.choose(items): optional picker (panel button "Check, choose and save…"). Everything that
   * would be saved is prepared first and held; choose() is then given the list and returns the items
   * to save, each with an optional keep[] of ticked legs. Without it the run saves everything it finds,
   * exactly as before, which is what the automatic run after login does.
   * Resolves with {saved: [file names], checked: [...], notes: [...], errors: [...]}.
   */
  function run(opts = {}) {
    if (running) return running;
    stopping = false;
    running = doRun(opts).finally(() => { running = null; stopping = false; pickAbort = null; });
    // v3.26: so Stop is live for a run started from anywhere, not only from a panel button
    // (the companion script and window.PairingSaver.run both come in here without calling sync).
    try { sync(); } catch (e) { }
    return running;
  }

  /**
   * v3.26 - the panel's "Stop". COOPERATIVE, not a kill: a run is stopped BETWEEN items, never
   * inside one. A save is all-or-nothing across its five outputs (both PDFs plus the converter's),
   * so a job already under way is always finished; what Stop prevents is the next month, the next
   * trip, the next letter reservation and the next save. An eCrew request already in flight is not
   * aborted either, so the stop lands at the next boundary rather than at once. Returns true if a
   * run was asked to stop.
   */
  function stopRun() {
    if (!running || stopping) return false;
    stopping = true;
    emit('log', 'Stopping: the item under way will be finished, then nothing further is saved.');
    if (pickAbort) { const a = pickAbort; pickAbort = null; try { a(); } catch (e) { } }
    return true;
  }

  async function doRun(opts) {
    const dry = !!opts.dryRun;
    // v3.3 — names already in the destination folders, so a revision saved outside the saver
    // (eCrew's own print, another device) is never handed out twice. Supplied by the caller.
    // v3.20: `existingNames` was read here and NOTHING ever supplied it, so rankFloorFromNames and
    // rosterLetterFloor - both correct and tested - were dead in practice. The always-on Mac now
    // publishes names.json beside state.json; it is read below, once `drop` exists.
    let existing = Array.isArray(opts.existingNames) ? opts.existingNames : [];
    const choose = !dry && typeof opts.choose === 'function' ? opts.choose : null;
    // With a picker, each item's save is held back as a closure and run only if it is ticked.
    const held = [];
    const commit = async job => { if (choose) { held.push(job); return; } if (stopped()) { say(`${job.label}: ready, not saved (stopped).`); return; } await job.run(); };
    const out = { version: VERSION, dryRun: dry, picked: !!choose, stopped: false, saved: [], unchanged: [], notes: [], errors: [], months: [] };
    const say = m => { out.notes.push(m); emit('log', m); };
    const fail = m => { out.errors.push(m); emit('err', m); };
    const savedFile = n => { out.saved.push(n + '.pdf'); emit('ok', (dry ? 'Would save ' : 'Saved ') + n + '.pdf'); };
    // v3.26 - checked at each boundary where stopping is safe: see stopRun(). Says so once.
    let stopNoted = false;
    const stopped = () => {
      if (!stopping) return false;
      out.stopped = true;
      if (!stopNoted) { stopNoted = true; say('Stopped on request; nothing further was saved.'); }
      return true;
    };

    let f;
    try { f = await openMySchedule(); } catch (e) { fail(e.message); emit('done', out); return out; }
    say('Crew Schedule > My Schedule is open.');
    // Where files go: the drop box (upload helper present and set up), else a chosen folder, else downloads.
    const hs = await helperStatus();
    const drop = hs && hs.configured ? makeDrop(askHelper, runIdOf(new Date())) : null;
    out.dropBox = drop ? hs.repo : null;
    const dir = dry || drop ? null : await saveFolder();
    out.folder = dir ? dir.name : null;
    if (hs && !hs.configured) say('The upload helper is installed but not set up (panel: "Drop box…").');
    // v3.20: the disk floor. names.json is written by the always-on Mac after each pull, so it lags by
    // up to one pull cycle - it is the backstop for state that has been lost or reset, not the primary
    // guard against two devices at once (that is the rank reservation). A missing or stale file is not
    // an error: the run carries on with whatever the caller supplied.
    if (drop && !existing.length) {
      try {
        const nj = await askHelper('get', { path: 'names.json' });
        if (nj && nj.text) {
          const j = JSON.parse(nj.text);
          const names = [];
          for (const list of Object.values(j.folders || {})) if (Array.isArray(list)) names.push(...list);
          if (names.length) {
            existing = names;
            say(`Disk floor: ${names.length} file names from names.json${j.at ? ' (' + String(j.at).slice(0, 16).replace('T', ' ') + ')' : ''}.`);
          }
        } else say('No names.json in the drop box yet; the disk floor is not in use.');
      } catch (e) { say(`Could not read names.json (${e.message}); carrying on without the disk floor.`); }
    }
    if (!dry) say(drop ? `Uploading to the drop box ${hs.repo}; nothing is downloaded here.` : dir ? `Saving straight into the folder "${dir.name}".` : 'Saving as browser downloads.');
    const deliver = async (blob, file, sub) => {
      if (drop) return drop.put(file, await blobB64(blob), !!sub);       // an upload that fails stops this item; it is retried next run
      if (dir) { try { return await writeInto(dir, blob, file, sub); } catch (e) { say(`Could not write into the folder (${e.message}); downloading instead.`); } }
      await download(blob, file); return file;
    };
    let st = await loadState();
    if (drop) {                                                          // the drop box's record is shared by every device
      try { st = mergeState(await drop.loadState(), st) || st; st.pairings = st.pairings || {}; st.rosters = st.rosters || {}; }
      catch (e) { fail(`Could not read the drop box (${e.message}). Nothing was saved.`); emit('done', out); return out; }
    }
    const persist = async () => { await saveState(st); if (drop) st = await drop.saveState(st, mergeState); };
    const today = todayParts();
    const cur = bidMonthOf(today);
    // The month just ended is closed out (Hours + final pairings) only if it was being tracked.
    const prev = shiftBidMonth(cur, -1);
    const months = [];
    if (st.rosters[monTag(prev.y, prev.m)] && !/^Hours /.test(st.rosters[monTag(prev.y, prev.m)].base)) months.push(prev);
    months.push(cur, shiftBidMonth(cur, 1));
    // v3.24: a 60-day award publishes two bid months at once, so the forward end is not fixed at
    // cur + 1. Each published month at the forward end adds the one after it (up to LOOKAHEAD
    // months past cur), so the walk always probes one month beyond the last published one and
    // stops there. for...of reads the array by index, so months pushed below are picked up.
    const LOOKAHEAD = 3;
    const lastForward = () => shiftBidMonth(cur, LOOKAHEAD);
    const seen = new Set();
    const indicators = {};
    const unack = { dates: [], months: [], items: [], shape: {} };                             // v3.8: for the logbook's red boxes

    for (const bid of months) {
      if (stopped()) break;
      const mon = monTag(bid.y, bid.m);
      const fmt = p => pad2(p.d) + MONTHS[p.m - 1];
      const head = `${mon} (${fmt(bid.from)} - ${fmt(bid.to)})`;
      const rec = { month: mon, published: false, roster: null, pairings: [] };
      out.months.push(rec);
      try {
        const sched = await scheduleFor(f, bid.fromIso, bid.toIso);
        const events = sched.SchedulerEvents || [];
        if (!events.length) { say(`${head}: not published yet.`); continue; }
        const ua = unackDays(events, bid.fromIso, bid.toIso);
        if (ua) { unack.dates.push(...ua); unack.months.push(mon); unack.items.push(...(unackItems(events) || [])); if (ua.length) say(`${head}: not yet acknowledged in eCrew: ${ua.join(', ')}.`); }
        unack.shape = { ...eventShape(events), ...unack.shape };
        rec.published = true;
        if (bid === months[months.length - 1] && num(bid.from) < num(lastForward().from)) months.push(shiftBidMonth(bid, 1));
        Object.assign(indicators, sched.Indicators || {});
        if (bid !== prev) showPeriod(f, bid);

        // ---- roster (v3.5: decided AFTER the pairings. Actuals overwrite the scheduled values in
        // a flight row's own column, so those times are blanked out of the roster fingerprint and
        // the flights are judged by the pairing test; the roster then follows what the pairings
        // found, which is how a plain retime still reaches it.)
        let lastR = st.rosters[mon] || null;
        let pairingRetimed = false;                      // only a hidden retime forces the roster
        const doRoster = async () => {
        if (stopped()) return;                           // a stop must not start the roster save either
        try {
          const utc = await rosterExport(f, bid.fromIso, bid.toIso, '2');           // 2 = UTC
          if (!/All times in UTC/i.test(utc.text)) throw new Error('The UTC report did not say "All times in UTC".');
          const shown = /(\d\d)\/(\d\d)\/(\d{4}) - (\d\d)\/(\d\d)\/(\d{4})/.exec(utc.text);
          if (shown && `${shown[3]}-${shown[1]}-${shown[2]}` !== bid.fromIso) throw new Error(`eCrew returned ${shown[0]} instead of ${fmt(bid.from)} - ${fmt(bid.to)}.`);
          const fp = rosterFingerprint(utc.text);
          // v3.3 — a roster saved outside the saver takes a letter state knows nothing about;
          // start from the highest one already on disk so the next save does not collide.
          let lastRf = lastR;
          if (lastR && lastR.fpv !== 2) {
            if (lastR.fp === rosterFingerprintV1(utc.text)) {
              lastRf = lastR = { ...lastR, fp, fpv: 2 };                       // unchanged; just re-based onto 3.5's fingerprint
              st.rosters[mon] = lastR;
              say(`${head}: the roster record was re-based onto the ${VERSION} comparison.`);
              if (!dry) await persist();
            } else say(`${head}: the record predates ${VERSION}; this save re-bases it.`);
          }
          if (lastR) {
            const probe = nextRoster(bid, today, fp + '~', lastR);                  // the base this save would use
            const onDisk = rosterLetterFloor(probe.base, existing);
            if (onDisk !== null && (lastR.base !== probe.base || (onDisk || '') > (lastR.letter || ''))) {
              say(`${head}: ${probe.base}${onDisk} is already on disk; carrying on from there.`);
              lastRf = { ...lastR, base: probe.base, letter: onDisk };
            }
          }
          const n = nextRoster(bid, today, fp, lastRf, pairingRetimed);
          rec.roster = { name: n.utc, unchanged: n.unchanged, first: !lastR };
          if (n.unchanged) { say(`${head}: roster unchanged (${n.utc}).`); out.unchanged.push(n.utc); }
          else {
            say(`${head}: roster ${!lastR ? 'published (first save)' : lastR.fp === fp ? 'follows a retimed pairing' : 'changed'}.`);
            await commit({
              kind: 'roster', id: 'r:' + mon, label: `${mon} roster`,
              detail: `${!lastR ? 'first save' : lastR.fp === fp ? 'follows a retimed pairing' : 'changed'} · ${n.utc} + ${n.lcl}`,
              run: async () => {
                if (!dry) {
                  const lcl = await rosterExport(f, bid.fromIso, bid.toIso, '1');   // 1 = local station
                  await deliver(utc.pdf, n.utc + '.pdf'); await deliver(lcl.pdf, n.lcl + '.pdf');
                  st.rosters[mon] = { base: n.base, letter: n.letter, fp, fpv: 2, at: Date.now() };
                  await persist();
                }
                savedFile(n.utc); savedFile(n.lcl);
              },
            });
          }
        } catch (e) { fail(`${head} roster: ${e.message}`); }
        };

        // ---- pairings (current version, incl. unacknowledged changes)
        try {
        for (const t of tripsOf(events, false)) {
          if (stopped()) break;
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          let pg = null;
          try {
            const utcUrl = await call(f, '/eCrew/CrewSchedule/RetrieveFLT1', flt1Params(t, 0));
            if (!/\/AIMS\/OKDetails\/Main\?/.test(utcUrl) || !/[?&]tm=0(&|$)/.test(utcUrl)) throw new Error('Unexpected details link.');
            pg = await openDetails(f, utcUrl);
            const info = pairingInfo(pg.g.model);
            if (!info.key) throw new Error('Could not read the trip date.');
            // A trip keeps the rostering day it was first saved under: a retime must produce the
            // next letter of that day, never a new trip on another day. See savedKeyFor().
            const stableKey = savedKeyFor(st.pairings, t.id);
            if (stableKey && stableKey !== info.key) {
              say(`${info.title}: eCrew now puts the first duty in ${info.key}; keeping the saved rostering day ${stableKey}.`);
              info.key = stableKey;
            }
            if (seen.has('k:' + info.key)) { pg.close(); pg = null; continue; }
            seen.add('k:' + info.key);
            let last = st.pairings[info.key] || null, movedFrom = null;
            if (!last) {      // same pairing (eCrew's route + start day), sign on moved into another rostering day: carry its letters on
              movedFrom = Object.keys(st.pairings).find(k => st.pairings[k].id === t.id && st.pairings[k].rank < 100) || null;
              if (movedFrom) last = st.pairings[movedFrom];
            }
            const iso = keyIso(info.key);
            const tag = iso in indicators ? tagOf(indicators[iso], info.title) : (last && last.tag) || '';
            // v3.3 — (1) is this "change" one that is already saved? Compare the trip flight by
            // flight with the snapshot of the last save; eCrew moves fields that do not change the
            // trip, and state can be behind the files. (2) never reuse a letter already on disk.
            const msnap = modelSnapshot(pg.g.model.Sectors);
            // v3.6 — is this worth saving? Flights, route, deadhead, or a scheduled time moving by
            // five hours or more. A tail swap, a crew change or a smaller retime is not.
            const hadSnap = !!(last && Array.isArray(last.msnap) && last.msnap.length);
            const becameFinal = info.allFlown && (!last || last.rank < 100);
            const why = hadSnap ? significantChange(last.msnap, msnap) : '';
            const notWorthIt = hadSnap && !why && !becameFinal;
            const onlyActuals = notWorthIt && actualsMoved(last.msnap, msnap);
            if (last && info.fp !== last.fp && notWorthIt) {
              const nm = pairingFileNames(info.key, pairingSuffix(last.rank), tag).utc;
              say(`${info.title} ${info.key}: already saved (${nm}) — ${onlyActuals ? 'only the actual times have moved' : 'nothing worth a revision moved (aircraft, crew or a small retime)'}.`);
              out.unchanged.push(nm);
              if (!dry) { st.pairings[info.key] = { ...last, fp: info.fp, msnap, at: Date.now() }; await persist(); }
              pg.close(); pg = null; continue;
            }
            if (last) {
              const floor = rankFloorFromNames(info.key, tag, existing);
              if (floor > last.rank && floor < 100) {
                say(`${info.title} ${info.key}: ${pairingFileNames(info.key, pairingSuffix(floor), tag).utc} is already on disk; carrying on from there.`);
                last = { ...last, rank: floor };
              }
            }
            /**
             * v3.21 — an F already on disk is terminal WHATEVER STATE REMEMBERS.
             *
             * The floor above is discarded at 100 and above (`floor < 100`), so a run whose state was
             * lost or re-based computed a final again, wrote a second `…F`, and the filer resolved the
             * clash by appending " 2". That is the duplicate-F mechanism behind the DEC26 mess: the
             * reservation's own "another device has already saved the final" check only fires when the
             * rival F is in STATE, and amnesia is precisely the case where it is not.
             *
             * Under the 18 Dec rule the new final becomes F and the existing one is demoted. The saver
             * cannot rename, so it records the demotion as a work order and declines to save until the
             * rename has been confirmed on disk. Declining is the safe direction: a part-applied
             * demotion leaves a 'j' pairing beside an 'F' payroll extract, across two folders.
             */
            const fFloor = rankFloorFromNames(info.key, tag, existing);
            if (fFloor >= 100 && (!last || last.rank < 100)) {
              const fname = pairingFileNames(info.key, 'F', tag).utc;
              const pending = st.pairings[info.key] && st.pairings[info.key].demoting;
              if (!dry && !pending) {
                const to = demotionTarget(info.key, tag, existing);
                const kinds = st.icsOff ? ['utc', 'lcl', 'xlsx'] : ['utc', 'lcl', 'ics', 'xlsx'];
                st.pairings[info.key] = openDemotion(st.pairings[info.key], to, kinds, Date.now());
                st.savedAt = Date.now();
                await persist();
                say(`${info.title} ${info.key}: ${fname} is already on disk and F is terminal. Recorded a pending demotion to ${pairingSuffix(to)}; not saving a second final until the rename is confirmed.`);
              } else {
                say(`${info.title} ${info.key}: ${fname} is on disk with a demotion still unconfirmed; not saving.`);
              }
              out.unchanged.push(fname);
              pg.close(); pg = null; continue;
            }
            const held0 = st.pairings[info.key];
            if (held0 && held0.demoting) {
              const chk = demotionSatisfied(info.key, tag, held0.demoting, existing);
              if (chk.ok) {
                st.pairings[info.key] = clearDemotion(held0, Date.now());
                st.savedAt = Date.now();
                await persist();
                say(`${info.title} ${info.key}: demotion to ${pairingSuffix(held0.demoting.to)} confirmed on disk; cleared.`);
              } else {
                say(`${info.title} ${info.key}: demotion to ${pairingSuffix(held0.demoting.to)} is unconfirmed (missing ${chk.missing.join(', ')}); not saving.`);
                pg.close(); pg = null; continue;
              }
            }
            let n = nextPairing(info.key, info.fp, info.allFlown, last);
            /**
             * v3.19 — RESERVE THE RANK BEFORE THE SLOW WORK.
             *
             * The letter is rendered INTO both PDFs (detailsPdf is given names.utc / names.lcl), so it
             * cannot be renumbered afterwards without re-rendering. And the gap between here and the
             * state write in run() spans PDF generation, the converter, every upload, and - whenever the
             * picker is shown - the user. Two devices in that window both pass their own compare-and-swap
             * and both write, because each sha is valid at the moment it is used. CAS protects the file;
             * it does not protect the decision. So the rank is claimed here, first, against a freshly read
             * sha: a rival claim is seen before any file carries the letter.
             *
             * A run that dies between the reservation and run() leaves a rank with no files. The next run
             * reads that rank as `last` and steps past it, so a crash costs a letter and never a
             * collision. The reservation carries last.msnap / last.legs forward so the crash does not
             * also blind the next run's change comparison.
             */
            if (stopped()) continue;                                      // stop before a letter is claimed, so none is burnt
            if (!dry && drop && !n.unchanged) {
              let claimed = false;
              for (let attempt = 0; attempt < 4 && !claimed; attempt++) {
                let remote = null;
                try { remote = await drop.loadState(); }                     // also refreshes the sha
                catch (e) { say(`${info.title} ${info.key}: could not re-read the drop box (${e.message}); saving without reserving the letter.`); break; }
                // Compare against the REMOTE record, never the merged one: on a retry our own
                // uncommitted reservation has the later `at` and would win the merge, which would make
                // this read as a rival's claim and skip a letter for nothing.
                const held = (remote && remote.pairings) ? remote.pairings[info.key] : null;
                if (held && held.id === t.id && held.rank >= n.rank) {
                  if (n.rank >= 100 && held.rank >= 100) {                   // the final is already saved elsewhere
                    say(`${info.title} ${info.key}: another device has already saved the final (${pairingFileNames(info.key, 'F', tag).utc}).`);
                    out.unchanged.push(pairingFileNames(info.key, 'F', tag).utc);
                    pg.close(); pg = null; n = null; break;
                  }
                  say(`${info.title} ${info.key}: another device holds ${pairingFileNames(info.key, pairingSuffix(held.rank), tag).utc}; taking the next letter.`);
                  n = nextPairing(info.key, info.fp, info.allFlown, held);
                }
                st = mergeState(remote, st) || st;
                st.pairings = st.pairings || {}; st.rosters = st.rosters || {};
                // carry msnap / legs forward so a crash between here and run() does not also blind
                // the next run's change comparison
                st.pairings[info.key] = { ...(held && held.id === t.id ? held : {}),
                  rank: n.rank, fp: info.fp, at: Date.now(), trip: info.title, route: t.croute,
                  id: t.id, tag, reserving: true };
                st.savedAt = Date.now();
                await saveState(st);
                try { claimed = await drop.trySaveState(st); }
                catch (e) { say(`${info.title} ${info.key}: could not reserve the letter (${e.message}).`); break; }
              }
              if (n === null) continue;                                       // final already saved elsewhere
              if (!claimed) say(`${info.title} ${info.key}: the letter could not be reserved after several tries; saving as ${pairingSuffix(n.rank) || '(no letter)'} anyway.`);
            }
            const names = pairingFileNames(info.key, n.suffix, tag);
            rec.pairings.push({ trip: info.title, key: info.key, name: names.utc, unchanged: n.unchanged, first: !last });
            if (n.unchanged) {
              say(`${info.title} ${info.key}: unchanged${onlyActuals ? ' — only the actual times have moved' : ''} (${names.utc}).`);
              out.unchanged.push(names.utc);
              // keep the snapshot current so the next run compares against today's actuals, but
              // never under a key this trip has not been saved under (a movedFrom entry stays put)
              if (!dry && onlyActuals && !movedFrom) { st.pairings[info.key] = { ...last, msnap, at: Date.now() }; await persist(); }
              pg.close(); pg = null; continue;
            }
            // The roster follows a pairing only where it cannot see the change itself (see
            // hiddenFromRoster). Forcing on every pairing save wrote a roster identical to one
            // already on disk, for real, on 29 Nov: a tail-only change to L2893 10DEC26.
            if (hadSnap && hiddenFromRoster(last.msnap, msnap)) pairingRetimed = true;
            say(`${info.title} ${info.key}: ${movedFrom ? 'moved from ' + movedFrom : last ? `changed — ${why}` : 'first save'}${n.rank === 100 ? ' (final)' : ''}.`);
            const utcPdf = detailsPdf(pg.g, info, 'UTC', names.utc);
            if (utcPdf.restWarning) say(utcPdf.restWarning);
            pg.close(); pg = null;
            pg = await openDetails(f, utcUrl.replace(/([?&])tm=0(&|$)/, '$1tm=2$2'));
            const lclInfo = pairingInfo(pg.g.model);
            if (lclInfo.flights.join() !== info.flights.join()) throw new Error('The local-time page lists different flights.');
            const lclPdf = detailsPdf(pg.g, lclInfo, 'LCL', names.lcl);
            if (lclPdf.restWarning) say(lclPdf.restWarning);
            pg.close(); pg = null;
            // The Unified Converter's Pairing PDFs + Payroll steps, run here on the same text that went into the PDFs.
            let conv = null;
            const convArgs = { utcPages: utcPdf.pages, lclPages: lclPdf.pages, utcName: names.utc + '.pdf', lclName: names.lcl + '.pdf' };
            try {
              if (typeof PSConv === 'undefined') throw new Error('converter not included in this build');
              conv = PSConv.convertPairing(convArgs);
            } catch (e) { fail(`${info.title} ${info.key}: PDFs are fine, but the conversion failed: ${e.message}`); }
            // What changed since the last save of this trip, flight by flight (state keeps the snapshot
            // next to the fingerprint). Nothing to compare with on a first save, or on a trip saved by
            // an older version that stored no snapshot: then the picker simply ticks everything.
            const snap = conv ? legSnapshot(conv.legList) : null;
            let diff = null;
            if (snap && last && Array.isArray(last.legs) && last.legs.length) {
              try { diff = diffLegs(last.legs, snap); } catch (e) { say(`${info.title} ${info.key}: could not compare with the last save (${e.message}).`); }
            }
            await commit({
              kind: 'pairing', id: 'p:' + info.key, label: `${info.title} ${info.key}`,
              detail: `${movedFrom ? 'moved from ' + movedFrom : last ? (why || 'changed') : 'first save'}${n.rank === 100 ? ' · final' : ''} · ${names.utc} + ${names.lcl}`,
              legs: conv ? conv.legList : null,                               // what the picker groups into duty periods
              changes: diff,                                                  // CHANGED / NEW marks and the default ticks
              /**
               * keep: ticked legs (see convertPairing). The two pairing PDFs are always saved whole —
               * they are eCrew's own document for the trip — so a part selection narrows only the
               * converter outputs, which are then marked "part" in their names so they can't be
               * mistaken for the whole trip. The trip is still recorded at this revision either way,
               * because the PDFs that went out are complete.
               */
              run: async (keep) => {
                const partial = !!(keep && conv && keep.some(k => k === false));
                let c = conv;
                if (partial) {
                  try { c = PSConv.convertPairing({ ...convArgs, keep }); }
                  catch (e) { fail(`${info.title} ${info.key}: PDFs are fine, but converting the chosen flights failed: ${e.message}`); c = null; }
                }
                const outNames = outputFileNames(info.key + n.suffix + (partial ? ' part' : ''));
                /**
                 * v3.23 - the three converter outputs do NOT carry the same legs: toCSV and
                 * payrollRows both drop gateways, toICS does not. So when a trip changes only in its
                 * gateway travel the payroll XLSX is identical to the one the last save already put in
                 * Claude Inbound, while the ICS has genuinely changed (the gateway is a calendar event)
                 * and the two PDFs have changed with it. Re-emitting the XLSX puts a second copy of the
                 * same extract in the Inbox to be injected twice (CJ, 22 Dec 2026).
                 * The test is the hash of the WHOLE trip's CSV, not of a part selection: toCSV is the
                 * converter's own view of the paid legs, so this cannot drift from what the XLSX carries
                 * the way a second copy of the gateway rule here would. This is why 3.22 kept toCSV when
                 * it stopped delivering the file.
                 */
                const payfp = conv ? hash(conv.csv) : null;
                const paySame = paidUnchanged(last, payfp, partial);
                if (!dry) {
                  await deliver(utcPdf.blob, names.utc + '.pdf'); await deliver(lclPdf.blob, names.lcl + '.pdf');
                  if (c) {
                    // v3.22 - the LogTen CSV is no longer produced (CJ, 21 Dec 2026). Suppressed at the OUTPUT layer
                    // only: toCSV and its goldens stay, so the bundled converter keeps matching the two
                    // app/core.js copies that are required to stay in step, and bringing it back is one line.
                    // Unlike icsOff this is not a shared switch, so it takes effect on a device only once that
                    // device has auto-updated to this version.
                    // v3.13 (CJ, 18 Dec 2026): the .ics can be switched off in the panel, now that CJs Logbook
                    // keeps the Work calendar up to date. Shared by every device through the drop box record.
                    if (!st.icsOff) await deliver(new Blob([c.ics], { type: 'text/calendar' }), outNames.ics, INBOUND);
                    if (!paySame) await deliver(new Blob([c.xlsx], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), outNames.xlsx, INBOUND);
                  }
                  if (movedFrom) delete st.pairings[movedFrom];
                  // The snapshot is of the whole pairing even when only a fragment was converted:
                  // the PDFs saved are complete, and the next run must compare against the whole trip.
                  // reserving is dropped here: the files are out, so this rank is no longer a claim.
                  st.pairings[info.key] = { rank: n.rank, fp: info.fp, at: Date.now(), trip: info.title, route: t.croute, id: t.id, tag, msnap, ...(snap ? { legs: snap } : {}), ...(payfp ? { payfp } : {}) };
                  await persist();
                }
                savedFile(names.utc); savedFile(names.lcl);
                if (partial) {
                  const gw = conv.total - conv.csvTotal;
                  say(`${info.title} ${info.key}: PDFs hold the whole trip; the payroll extract covers ${c ? c.csvLegs : 0} of ${conv.csvTotal} paid flights` +
                      (gw ? ` (${gw} gateway${gw === 1 ? '' : 's'} carry no converter row).` : '.'));
                }
                if (paySame) say(`${info.title} ${info.key}: the paid flights are unchanged (gateway travel only), so the payroll extract is the one already saved and is not written again.`);
                if (c) {
                  const emitted = [];
                  if (!st.icsOff) emitted.push('ics');
                  if (!paySame) emitted.push('xlsx');
                  for (const k of emitted) { out.saved.push(outNames[k]); emit('ok', (dry ? 'Would save ' : 'Saved ') + outNames[k] + ' (Claude Inbound)'); }
                }
              },
            });
          } catch (e) { fail(`${t.label} ${t.start.slice(0, 10)}: ${e.message}`); }
          finally { if (pg) pg.close(); }
        }
        } finally { await doRoster(); }                  // the roster is decided even if the trips could not be listed
      } catch (e) { fail(`${head}: ${e.message}`); }
    }
    // ---- the picker: everything found is ready; the user ticks what to save (and which flights)
    if (choose) {
      let chosen = [];
      if (held.length) {
        say(`Nothing has been saved yet: ${held.length} item(s) are ready to choose from.`);
        try { chosen = (await choose(held, out)) || []; }
        catch (e) { fail(`Choosing was cancelled (${e.message}). Nothing was saved.`); chosen = []; }
      }
      if (!chosen.length && !stopped()) say('Nothing was chosen; nothing saved.');
      for (const { job, keep } of chosen) {
        if (stopped()) break;
        try { await job.run(keep); } catch (e) { fail(`${job.label}: ${e.message}`); }
      }
    }
    try { showPeriod(f, cur); } catch (e) { }
    out.unack = unack.dates;
    if (!dry) st.unack = { dates: [...new Set(unack.dates)].sort(), items: unack.items, eventFields: unack.shape, at: new Date().toISOString(), src: `Pairing Saver ${VERSION}: eCrew My Schedule, current vs published, ${unack.months.join(' ') || 'no month to compare'}` };
    if (!dry) { st.lastRun = { at: Date.now(), saved: out.saved, errors: out.errors, device: navigator.platform }; try { await persist(); } catch (e) { fail('Could not update the record in the drop box: ' + e.message); } }
    say(out.saved.length ? `${dry ? 'Would save' : 'Saved'} ${out.saved.length} file(s)${out.stopped ? ', then stopped' : ''}.`
        : out.stopped ? 'Stopped; nothing was saved.' : 'Nothing has changed; nothing saved.');
    emit('done', out);
    return out;
  }

  /** Tell the script which version of a trip (or month's roster) was saved last, e.g. after saving by hand. */
  async function setLastPairing(key, suffix) {
    const hs = await helperStatus();
    const drop = hs && hs.configured ? makeDrop(askHelper, 'x') : null;
    let st = await loadState();
    if (drop) st = mergeState(await drop.loadState(), st) || st;
    st.pairings = st.pairings || {};
    const r = pairingRank(suffix);
    if (suffix == null) delete st.pairings[key];
    else if (r == null) throw new Error('Letter must be empty, a-z (not f) or F.');
    else st.pairings[key] = { rank: r, fp: 'manual', at: Date.now() };
    await saveState(st);
    if (drop) st = await drop.saveState(st, mergeState);
  }

  /** v3.13: switch the calendar .ics on or off for every device (kept in the shared record). Returns the new value. */
  async function setIcsOff(off) {
    const hs = await helperStatus();
    const drop = hs && hs.configured ? makeDrop(askHelper, 'x') : null;
    let st = await loadState();
    if (drop) st = mergeState(await drop.loadState(), st) || st;
    st.pairings = st.pairings || {}; st.rosters = st.rosters || {};
    if (off) st.icsOff = true; else delete st.icsOff;
    st.savedAt = Date.now();                                             // so the delete wins the merge
    await saveState(st);
    if (drop) st = await drop.saveState(st, mergeState);
    return !!off;
  }
  async function icsIsOff() {
    let st = await loadState();
    try { const hs = await helperStatus(); if (hs && hs.configured) st = newerState(await makeDrop(askHelper, 'x').loadState(), st) || st; } catch (e) { }
    return !!st.icsOff;
  }

  // ================================================================ panel

  const css = `
  #ps-btn{position:fixed;right:14px;bottom:14px;z-index:2147483646;background:#1565c0;color:#fff;border:0;border-radius:22px;padding:10px 16px;font:600 14px -apple-system,system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)}
  #ps-panel{position:fixed;right:10px;bottom:62px;z-index:2147483647;width:min(380px,calc(100vw - 20px));max-height:70vh;overflow:auto;background:#fff;color:#111;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.4);font:13px -apple-system,system-ui,sans-serif;padding:12px}
  #ps-panel h3{margin:2px 0 8px;font-size:15px}
  #ps-panel .l{padding:2px 0;color:#444} #ps-panel .ok{color:#2e7d32;font-family:ui-monospace,Menlo,monospace;font-size:12px} #ps-panel .err{color:#b00020}
  #ps-panel button{margin:8px 6px 0 0;padding:6px 10px;border-radius:6px;border:1px solid #1565c0;background:#1565c0;color:#fff;font:600 13px -apple-system,system-ui,sans-serif}
  #ps-panel button.sec{background:#fff;color:#1565c0} #ps-panel button:disabled{opacity:.5}
  /* picker: the app's own flight selection (duty groups, half-ticked headers), in the panel */
  #ps-pick{margin:8px 0 0}
  #ps-pick .item{border:1px solid #d8d8d8;border-radius:8px;margin:6px 0;overflow:hidden}
  #ps-pick .item.off{opacity:.45}
  #ps-pick label{display:block;margin:0;padding:6px 8px;font-weight:400;color:#111;line-height:1.35}
  #ps-pick .item-head{background:#f4f7fb;font-weight:600;border-bottom:1px solid #e4e4e4}
  #ps-pick .duty-head{background:#fafafa;border-top:1px solid #ededed;font-weight:600}
  #ps-pick .leg{padding-left:24px;border-top:1px solid #f2f2f2}
  #ps-pick .leg.off{opacity:.45}
  #ps-pick .meta{display:block;color:#666;font-size:11.5px;font-weight:400}
  #ps-pick input{margin:0 7px 0 0;vertical-align:baseline}
  #ps-pick .note{color:#8a5300;font-size:11.5px;padding:2px 8px 6px}
  #ps-pick .count{color:#444;padding:2px 0}
  /* what changed since the last save of this trip */
  #ps-pick .leg.changed{background:#fff8e6} #ps-pick .leg.new{background:#eefaef}
  #ps-pick .leg.gone{background:#fafafa;border-top:1px dashed #cfcfcf;padding-left:24px;color:#666}
  #ps-pick .badge{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;font-size:10px;font-weight:700;letter-spacing:.03em;vertical-align:1px}
  #ps-pick .badge.changed{background:#8a5300;color:#fff} #ps-pick .badge.new{background:#2e7d32;color:#fff}
  #ps-pick .badge.removed{background:#b00020;color:#fff}
  #ps-pick .was{display:block;color:#8a5300;font-size:11.5px}
  #ps-pick .leg.new .was{color:#2e7d32} #ps-pick .leg.gone .was{color:#777}`;

  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const c of kids) e.append(c);
    return e;
  };

  // ---- the picker (manual run only). Everything is already prepared and nothing has been saved yet.
  const DAYMIN = 1440;
  const clockOf = m => { const t = ((m % DAYMIN) + DAYMIN) % DAYMIN; return pad2(Math.floor(t / 60)) + ':' + pad2(t % 60); };
  const dayOf = m => new Date(Math.floor(m / DAYMIN) * 86400000)
    .toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const relOf = (m, base) => { const d = Math.floor(m / DAYMIN) - base; return d ? (d > 0 ? '+' : '') + d : ''; };

  /**
   * Ask which prepared items to save, and which of a pairing's flights to convert. Resolves with
   * [{job, keep}]; keep is left out when every flight of that pairing is ticked, so the files are
   * then byte for byte what a plain run writes. Behaviour follows the Unified Converter's own flight
   * selection: everything ticked to begin with, a duty header ticks or unticks its own flights and
   * shows half-ticked when only some are, and Save is disabled with nothing ticked.
   */
  function pickItems(items) {
    return new Promise(resolve => {
      showPanel();                                                   // nothing to tick on a hidden panel
      const box = h('div', { id: 'ps-pick' });
      const groups = items.map(it => (it.legs && it.legs.length ? dutyGroups(it.legs) : null));
      // What this item's flights would be if only the changes were wanted, or null when there is
      // nothing to compare with (first save, no stored snapshot) or when no flight's own fields moved.
      const changed = items.map((it, k) => {
        if (!groups[k] || !it.changes) return null;
        const want = it.changes.legs.map(c => c.status !== 'same');
        return want.some(Boolean) && !want.every(Boolean) ? want : null;
      });
      // Default ticks on a revision with changes: only the new and changed flights, as the app does.
      const sel = items.map((it, k) => (groups[k] ? (changed[k] ? changed[k].slice() : it.legs.map(() => true)) : [true]));
      const itemChecks = [], dutyChecks = [], legChecks = [], itemEls = [], notes = [];

      items.forEach((it, k) => {
        const card = h('div', { class: 'item' });
        const head = h('input', { type: 'checkbox', class: 'ps-c' });
        head.addEventListener('change', () => { sel[k] = sel[k].map(() => head.checked); apply(); });
        itemChecks.push(head);
        const tally = [];
        if (it.changes) {
          const n = s => it.changes.legs.filter(c => c.status === s).length;
          if (n('changed')) tally.push(`${n('changed')} changed`);
          if (n('new')) tally.push(`${n('new')} new`);
          if (it.changes.removed.length) tally.push(`${it.changes.removed.length} gone`);
          if (!tally.length) tally.push('no flight changed');
        }
        card.append(h('label', { class: 'item-head' }, head, h('span', {}, it.label),
          h('span', { class: 'meta' }, [it.detail || '', tally.join(', ')].filter(Boolean).join(' · '))));
        if (groups[k]) {
          groups[k].forEach((duty, d) => {
            const first = it.legs[duty.idx[0]], n = duty.idx.length;
            const dc = h('input', { type: 'checkbox', class: 'ps-c' });
            dc.addEventListener('change', () => { for (const i of duty.idx) sel[k][i] = dc.checked; apply(); });
            dutyChecks.push({ el: dc, k, idx: duty.idx });
            card.append(h('label', { class: 'duty-head' }, dc, h('span', {}, `Duty ${d + 1}`),
              h('span', { class: 'meta' }, `${dayOf(duty.start)} · ${first.on != null ? 'on ' + clockOf(first.on) + 'z · ' : ''}${n} flight${n > 1 ? 's' : ''}`)));
            for (const i of duty.idx) {
              const leg = it.legs[i], base = Math.floor(leg.std / DAYMIN);
              const ch = it.changes ? it.changes.legs[i] : null;
              const lc = h('input', { type: 'checkbox', class: 'ps-c' });
              lc.addEventListener('change', () => { sel[k][i] = lc.checked; apply(); });
              legChecks.push({ el: lc, k, i });
              const row = h('label', { class: 'leg' + (ch && ch.status !== 'same' ? ' ' + ch.status : '') }, lc,
                h('span', {}, `${leg.flight}${leg.dh ? '*' : ''}  ${leg.dep} → ${leg.arr}`));
              if (ch && ch.status !== 'same') row.append(h('span', { class: 'badge ' + ch.status }, ch.status === 'new' ? 'NEW' : 'CHANGED'));
              row.append(h('span', { class: 'meta' }, `${dayOf(leg.std)} · ${clockOf(leg.std)}z – ${clockOf(leg.sta)}z${relOf(leg.sta, base)}`));
              // What it was, for the fields the app compares
              if (ch && ch.status === 'changed') {
                const t = m => (m == null ? '—' : clockOf(m) + 'z');
                const LAB = { on: 'sign on', std: 'STD', sta: 'STA', off: 'sign off' };
                const bits = [];
                for (const fl of ['on', 'std', 'sta', 'off']) if (fl in ch.was) bits.push(`${LAB[fl]} ${t(ch.was[fl])} → ${t(leg[fl])}`);
                if ('dh' in ch.was) bits.push(leg.dh ? 'now a deadhead' : 'no longer a deadhead');
                if ('tail' in ch.was) bits.push(`tail ${ch.was.tail || 'none'} → ${leg.tail || 'none'}`);
                if (ch.movedDay) bits.push('moved to another day: delete the old calendar event');
                row.append(h('span', { class: 'was' }, bits.join(' · ')));
              }
              card.append(row);
            }
          });
          // Flights that have gone since the last save: the ICS can't delete events, so they are listed
          for (const r of (it.changes ? it.changes.removed : [])) {
            card.append(h('div', { class: 'leg gone' },
              h('span', {}, `${r.flight}${r.dh ? '*' : ''}  ${r.dep} → ${r.arr}`),
              h('span', { class: 'badge removed' }, 'GONE'),
              h('span', { class: 'meta' }, `was ${dayOf(r.std)} · ${clockOf(r.std)}z – ${clockOf(r.sta)}z`),
              h('span', { class: 'was' }, 'not in this version: delete it from your calendar (and LogTen, if imported)')));
          }
          const note = h('div', { class: 'note' }, '');
          notes.push({ el: note, k });
          card.append(note);
        }
        itemEls.push(card);
        box.append(card);
      });

      const count = h('div', { class: 'count' }, '');
      const toggle = h('button', { class: 'sec' }, 'Select none');
      const save = h('button', {}, 'Save selected');
      const cancel = h('button', { class: 'sec' }, 'Cancel');
      // Back to the default ticks after fiddling; only there when something can be compared
      const onlyChanged = h('button', { class: 'sec' }, 'Only changes');
      onlyChanged.addEventListener('click', () => {
        items.forEach((_, k) => { if (changed[k]) sel[k] = changed[k].slice(); });
        apply();
      });
      const bar = h('div', {}, save, toggle, ...(changed.some(Boolean) ? [onlyChanged] : []), cancel);

      const anyOn = k => sel[k].some(Boolean);
      function apply() {
        for (const { el, k, i } of legChecks) { el.checked = sel[k][i]; el.closest('.leg').classList.toggle('off', !sel[k][i]); }
        // A duty's box is ticked when all its flights are, half-ticked when some are
        for (const { el, k, idx } of dutyChecks) {
          const on = idx.filter(i => sel[k][i]).length;
          el.checked = on === idx.length;
          el.indeterminate = on > 0 && on < idx.length;
        }
        items.forEach((it, k) => {
          const on = sel[k].filter(Boolean).length, total = sel[k].length;
          itemChecks[k].checked = on === total;
          itemChecks[k].indeterminate = on > 0 && on < total;
          itemEls[k].classList.toggle('off', !on);
        });
        for (const { el, k } of notes) {
          const on = sel[k].filter(Boolean).length, total = sel[k].length;
          el.textContent = on && on < total
            ? `Both PDFs still hold the whole trip; the CSV, ICS and payroll files will cover these ${on} of ${total} flights and are named "… part".`
            : '';
        }
        const picked = items.filter((_, k) => anyOn(k)).length;
        count.textContent = `${picked} of ${items.length} item(s) selected.`;
        save.textContent = picked ? `Save ${picked} item(s)` : 'Save selected';
        save.disabled = !picked;
        toggle.textContent = items.every((_, k) => sel[k].every(Boolean)) ? 'Select none' : 'Select all';
      }

      const finish = result => { pickAbort = null; box.remove(); count.remove(); bar.remove(); resolve(result); };
      pickAbort = () => finish([]);                                    // v3.26: Stop closes the picker, saving nothing
      toggle.addEventListener('click', () => {
        const on = !items.every((_, k) => sel[k].every(Boolean));             // anything unticked → tick all
        items.forEach((_, k) => { sel[k] = sel[k].map(() => on); });
        apply();
      });
      cancel.addEventListener('click', () => finish([]));
      save.addEventListener('click', () => finish(items
        .map((it, k) => ({ job: it, keep: groups[k] && !sel[k].every(Boolean) ? sel[k].slice() : null }))
        .filter((_, k) => anyOn(k))));

      apply();
      logBox.append(box, count, bar);
      panel.scrollTop = panel.scrollHeight;
    });
  }

  let panel = null, logBox = null, btns = [], icsBtn = null, stopBtn = null;
  function showPanel() {
    if (panel) { panel.style.display = ''; return; }
    logBox = h('div', {});
    const go = dry => { logBox.textContent = ''; run({ dryRun: dry }); sync(); };
    btns = [h('button', { onclick: () => go(false) }, 'Check and save now'),
      // Same run, but it stops with everything prepared and lets the user tick items, duty periods or single flights.
      h('button', { class: 'sec', onclick: () => { logBox.textContent = ''; run({ choose: pickItems }); sync(); } }, 'Check, choose and save…'),
      h('button', { class: 'sec', onclick: () => go(true) }, 'Check only'),
      h('button', { class: 'sec', onclick: fixLetter }, 'Fix a letter…'),
      // v3.26 - enabled only while a run is going. Finishes the item under way, then stops.
      stopBtn = h('button', { class: 'sec', disabled: 'disabled', onclick: () => { stopRun(); sync(); } }, 'Stop'),
      icsBtn = h('button', { class: 'sec', onclick: async () => {
        try {
          const off = await setIcsOff(!(await icsIsOff()));
          icsBtn.textContent = `Calendar .ics: ${off ? 'Off' : 'On'}`;
          logBox.append(h('div', { class: 'l' }, off ? 'Calendar .ics files are off on every device (CJs Logbook keeps the Work calendar up to date).' : 'Calendar .ics files are on again on every device.'));
        } catch (e) { logBox.append(h('div', { class: 'err' }, e.message)); }
      } }, 'Calendar .ics: …'),
      h('button', { class: 'sec', onclick: async () => { try { const r = await askHelper('setup', {}, 600000); logBox.append(h('div', { class: 'l' }, r.message)); } catch (e) { logBox.append(h('div', { class: 'err' }, /did not answer/.test(e.message) ? 'The upload helper userscript is not installed in this browser.' : e.message)); } } }, 'Drop box…'),
      h('button', { class: 'sec', onclick: async () => { try { const n = await chooseFolder(); logBox.append(h('div', { class: 'l' }, `Files will be saved straight into "${n}".`)); } catch (e) { if (e.name !== 'AbortError') logBox.append(h('div', { class: 'err' }, e.message)); } } }, 'Save folder…'), h('button', { class: 'sec', onclick: () => { panel.style.display = 'none'; } }, 'Hide')];
    panel = h('div', { id: 'ps-panel' }, h('h3', {}, `Pairing Saver ${VERSION} (look and save only)`), logBox, h('div', {}, ...btns));
    document.body.append(panel);
    icsIsOff().then(off => { icsBtn.textContent = `Calendar .ics: ${off ? 'Off' : 'On'}`; }, () => { });
  }
  const sync = () => {
    for (const b of btns.slice(0, 4)) b.disabled = !!running;
    if (stopBtn) { stopBtn.disabled = !running || stopping; stopBtn.textContent = stopping ? 'Stopping…' : 'Stop'; }
    if (running) running.finally(() => setTimeout(sync, 0));
  };
  listeners.push((kind, msg) => {
    if (!logBox || kind === 'done') return;
    logBox.append(h('div', { class: kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : 'l' }, msg));
    panel.scrollTop = panel.scrollHeight;
  });
  async function fixLetter() {                                           // only ever opened by a tap
    const key = (prompt('Trip date as in the file name, e.g. 19NOV26') || '').trim().toUpperCase();
    if (!key) return;
    const v = prompt(`Last version you saved of ${key}: leave empty for the first (no letter), or a letter (a, b, …) or F`, '');
    if (v === null) return;
    try { await setLastPairing(key, v.trim() === 'F' ? 'F' : v.trim().toLowerCase()); alert('Noted.'); } catch (e) { alert(e.message); }
  }

  // v3.14/3.15 (CJ, 18DEC26): eCrew signs out after inactivity even with the tab open, and quiet server
  // reads did not stop it. While nobody is using the Dashboard (tab hidden, or no real input for
  // 3 min), at a random 6-15 minute gap, the Dashboard reloads itself (CJ's choice, 3.15: it is
  // eCrew's landing page). It does not reload while a save is running or while the Bidline Bidding
  // page is open inside it; then it only sends a mouse movement. A reload starts the automatic
  // check only if the last one was over an hour ago. Look and save only: nothing is clicked or changed; it stops once signed out.
  const biddingOpen = () => { try { return [...document.querySelectorAll('iframe')].some(f => /BidlineBidding/i.test(f.contentWindow.location.pathname)); } catch (e) { return true; } };
  function nudge() {
    let lastInput = Date.now();
    for (const ev of ['mousemove', 'keydown', 'pointerdown', 'wheel', 'touchstart']) document.addEventListener(ev, e => { if (e.isTrusted) lastInput = Date.now(); }, true);
    const gap = () => (6 + Math.random() * 9) * 60e3;
    const tick = () => {
      if (typeof window.MenuCall !== 'function') return;                 // no live Dashboard: signed out
      if (document.hidden || Date.now() - lastInput > 3 * 60e3) {
        if (!running && !biddingOpen()) {
          try { sessionStorage.setItem('ps-reload', String(Date.now())); } catch (e) { }
          location.reload(); return;
        }
        const x = 5 + Math.random() * 50, y = 5 + Math.random() * 50;
        for (const t of [document, document.body]) t.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
      }
      setTimeout(tick, gap());
    };
    setTimeout(tick, gap());
  }

  function boot() {
    if (document.getElementById('ps-btn')) return;
    document.head.append(h('style', {}, css));
    document.body.append(h('button', { id: 'ps-btn', onclick: showPanel }, '💾 Pairing Saver'));
    nudge();
    // After login: run by itself, once per login (sessionStorage is emptied when eCrew logs out).
    if (window.__PS_NO_AUTORUN) return;
    // A keep-alive reload (3.15) runs the automatic check only when the last one was over an hour
    // ago (3.16/3.17, CJ chose hourly: every reload would mean 100+ full checks a day).
    try { const r = +sessionStorage.getItem('ps-reload') || 0; sessionStorage.removeItem('ps-reload'); if (r && Date.now() - r < 2 * 60e3 && Date.now() - (+sessionStorage.getItem('ps-autorun') || 0) < 3600e3) return; } catch (e) { }
    // One-touch login (companion script) or the "#ps-go" shortcut: run now, even inside the 30-minute window.
    let oneTouch = /(^|[#&])ps-go\b/.test(location.hash);
    try { const t = +sessionStorage.getItem('ps-go') || 0; if (t && Date.now() - t < 10 * 60 * 1000) oneTouch = true; sessionStorage.removeItem('ps-go'); } catch (e) { }
    if (oneTouch && location.hash) try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
    let fresh = true;
    try { fresh = Date.now() - (+sessionStorage.getItem('ps-autorun') || 0) > 30 * 60 * 1000; } catch (e) { }
    if (!fresh && !oneTouch) return;
    try { sessionStorage.setItem('ps-autorun', String(Date.now())); } catch (e) { }
    setTimeout(() => { showPanel(); logBox.textContent = ''; run({}); sync(); }, 2500);
  }

  window.PairingSaver = { version: VERSION, run, stopRun, pickItems, dutyGroups, loadState, saveState, setLastPairing, chooseFolder, saveFolder, onEvent: l => listeners.push(l), _: { scheduleFor, openMySchedule, tripsOf, openDetails, scrapeDetails, detailsPdf, rosterExport, call, flt1Params, pairingInfo } };
  if (document.body) boot(); else addEventListener('DOMContentLoaded', boot);
})();
