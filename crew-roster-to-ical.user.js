// ==UserScript==
// @name         Crew Roster → iCal
// @namespace    roster-exporter
// @version      4.0.1
// @description  Read-only export of the Crew Access roster to iCal, by file or by auto-published calendar feed. Never trades, swaps, accepts or acknowledges anything.
// @author       built with Claude
// @match        https://crewaccess.alaskaair.com/access-ui/*
// @match        https://crewaccess.alaskaair.com/crewaccess/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @connect      api.github.com
// @noframes
// @homepageURL  https://github.com/V1-cut/ecrew-pairing-saver
// @updateURL    https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/crew-roster-to-ical.user.js
// @downloadURL  https://raw.githubusercontent.com/V1-cut/ecrew-pairing-saver/main/crew-roster-to-ical.user.js
// ==/UserScript==

/*  SAFETY CONTRACT
 *  ---------------
 *  This script takes no action on your roster. Verifiable properties:
 *
 *   - It never clicks, focuses or activates any Crew Access element. The one
 *     .click() call in this file is on an <a download> element the script
 *     creates itself, purely to hand you the .ics file. It is appended off
 *     screen and removed again, and is never part of the roster component
 *     tree.
 *   - No .submit(), no requestSubmit(), no dispatchEvent anywhere.
 *   - Against Crew Access it issues no POST, PUT, PATCH or DELETE of any
 *     kind. The only request it can make to crewaccess.alaskaair.com is a
 *     single GET to the roster endpoint the page itself already calls, and
 *     only when you tap "Copy roster JSON".
 *   - The calendar feed does write, but only ever to api.github.com. That is
 *     enforced by a host allowlist in RosterFeed.request(), which throws
 *     before any non-GET request to any other host. Your roster data goes to
 *     your own gist and nowhere else.
 *   - Its own controls are fixed-position children of <body> and stop
 *     propagation on every pointer and key event, so a tap can never fall
 *     through to the clickable activity panels underneath.
 *   - Trade, swap, pick-up, drop, accept and acknowledge are therefore
 *     unreachable from this code.
 *
 *  All parsing and calendar construction happens locally in your browser.
 *  Nothing is transmitted anywhere.
 */

/* Shared calendar-title overrides.
   One table, read by both the API path and the rendered-page fallback, so a
   roster code is titled the same whichever path produced the event.
   This is the block to edit to retitle a code. */
(function (global) {
  'use strict';

  // Keyed by roster activity code. `summary` replaces the event's title, and
  // the wording it replaced is written to LOCATION, so the airline's own name
  // for the activity is still on the event. Codes not listed are untouched.
  // `summary`  - the title the event gets instead of the airline's wording.
  // `location` - a string writes that text to LOCATION; omit it to leave
  //              LOCATION as it was (normally the station).
  var TITLE_OVERRIDE = {
    FXX: { summary: 'OFF', location: 'Reserve Off Duty (FXX)' },
    FTF: { summary: 'OFF', location: 'Traded Reserve Days (FTF)' },
    FAS: { summary: 'Airport Standby' }
  };

  // Titles only. Never touches times, all-day, free/busy or UIDs, so an
  // override cannot change what the calendar says about your availability.
  function apply(ev, code) {
    var o = TITLE_OVERRIDE[String(code || '').toUpperCase()];
    if (!o) return ev;
    var replaced = ev.summary;
    if (o.summary) ev.summary = o.summary;
    // LOCATION changes only where the override asks for it: `true` moves the
    // title it replaced into LOCATION, a string sets LOCATION literally, and
    // an absent `location` leaves the station in place.
    if (o.location === true) ev.location = replaced;
    else if (typeof o.location === 'string') ev.location = o.location;
    return ev;
  }

  global.RosterTitles = { TITLE_OVERRIDE: TITLE_OVERRIDE, apply: apply };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RosterTitles;
})(typeof window !== 'undefined' ? window : globalThis);

/* Crew Access roster -> iCal core.
   Pure, browser-compatible. No network, no mutation, no DOM writes.
   Exposed as global RosterCore (and module.exports under Node for testing). */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ config */

  // How each roster activity code is presented in the calendar.
  // Edit freely: `label` is the human name, `include:false` hides the code
  // entirely, `allDay:true` makes it an all-day event, `busy` sets free/busy.
  var CODES = {
    // allDay: true = always all-day, false = always timed,
    // 'auto' = all-day only when the activity covers a whole local day.
    FXX: { label: 'Day off', allDay: 'auto', include: true, busy: 'FREE' },
    FTF: { label: 'Day off', allDay: 'auto', include: true, busy: 'FREE' },
    FAM: { label: 'Reserve', allDay: false,  include: true, busy: 'BUSY' }
  };
  var CODE_DEFAULT = { label: null, allDay: 'auto', include: true, busy: 'BUSY' };

  // Applies the shared TITLE_OVERRIDE table (see top of file) to a built event.
  function applyTitleOverride(ev, code) {
    var T = global.RosterTitles;
    return T ? T.apply(ev, code) : ev;
  }

  // An activity shorter than this never becomes an all-day event.
  var FULL_DAY_MS = 23 * 3600000;

  // Station -> IANA timezone. Used to convert the roster's displayed local
  // wall-clock times into exact instants. Unknown stations fall back to the
  // UTC offset observed at the activity's start.
  var STATION_TZ = {
    // Pacific
    SEA:'America/Los_Angeles', PDX:'America/Los_Angeles', PAE:'America/Los_Angeles',
    GEG:'America/Los_Angeles', SFO:'America/Los_Angeles', SJC:'America/Los_Angeles',
    OAK:'America/Los_Angeles', LAX:'America/Los_Angeles', SAN:'America/Los_Angeles',
    BUR:'America/Los_Angeles', ONT:'America/Los_Angeles', SNA:'America/Los_Angeles',
    SMF:'America/Los_Angeles', FAT:'America/Los_Angeles', PSP:'America/Los_Angeles',
    RNO:'America/Los_Angeles', LAS:'America/Los_Angeles', EUG:'America/Los_Angeles',
    MFR:'America/Los_Angeles', RDM:'America/Los_Angeles', BLI:'America/Los_Angeles',
    // Mountain
    SLC:'America/Denver', DEN:'America/Denver', BOI:'America/Boise',
    MSO:'America/Denver', BZN:'America/Denver', GTF:'America/Denver',
    BIL:'America/Denver', JAC:'America/Denver', ABQ:'America/Denver',
    PHX:'America/Phoenix', TUS:'America/Phoenix',
    // Central
    DFW:'America/Chicago', ORD:'America/Chicago', MSP:'America/Chicago',
    IAH:'America/Chicago', AUS:'America/Chicago', MCI:'America/Chicago',
    STL:'America/Chicago', NNO:'America/Chicago', MSY:'America/Chicago',
    OMA:'America/Chicago', OKC:'America/Chicago', SAT:'America/Chicago',
    // Eastern
    BOS:'America/New_York', DCA:'America/New_York', IAD:'America/New_York',
    JFK:'America/New_York', EWR:'America/New_York', LGA:'America/New_York',
    ATL:'America/New_York', MCO:'America/New_York', MIA:'America/New_York',
    FLL:'America/New_York', TPA:'America/New_York', RSW:'America/New_York',
    PHL:'America/New_York', BWI:'America/New_York', CLT:'America/New_York',
    DTW:'America/New_York', PIT:'America/New_York', RDU:'America/New_York',
    IND:'America/Indiana/Indianapolis', CMH:'America/New_York',
    // Alaska
    ANC:'America/Anchorage', FAI:'America/Anchorage', JNU:'America/Anchorage',
    KTN:'America/Anchorage', SIT:'America/Anchorage', BET:'America/Anchorage',
    OME:'America/Anchorage', OTZ:'America/Anchorage', BRW:'America/Anchorage',
    ADQ:'America/Anchorage', CDV:'America/Anchorage', YAK:'America/Anchorage',
    PSG:'America/Anchorage', WRG:'America/Anchorage', DUT:'America/Anchorage',
    // Hawaii
    HNL:'Pacific/Honolulu', OGG:'Pacific/Honolulu', KOA:'Pacific/Honolulu',
    LIH:'Pacific/Honolulu', ITO:'Pacific/Honolulu',
    // Mexico / Central America / Caribbean
    SJD:'America/Mazatlan', PVR:'America/Mazatlan', MZT:'America/Mazatlan',
    LTO:'America/Mazatlan', CUN:'America/Cancun', MEX:'America/Mexico_City',
    GDL:'America/Mexico_City', BJX:'America/Mexico_City', ZIH:'America/Mexico_City',
    ZLO:'America/Mexico_City', HUX:'America/Mexico_City', OAX:'America/Mexico_City',
    LIR:'America/Costa_Rica', SJO:'America/Costa_Rica', BZE:'America/Belize',
    GUA:'America/Guatemala', SAL:'America/El_Salvador', PTY:'America/Panama',
    NAS:'America/Nassau', MBJ:'America/Jamaica', PUJ:'America/Santo_Domingo',
    SJU:'America/Puerto_Rico', LLB:'America/Havana',
    // Canada
    YVR:'America/Vancouver', YYC:'America/Edmonton', YEG:'America/Edmonton',
    YYZ:'America/Toronto', YUL:'America/Toronto', YLW:'America/Vancouver',
    // Pacific / Asia
    GUM:'Pacific/Guam', NRT:'Asia/Tokyo', HND:'Asia/Tokyo', ICN:'Asia/Seoul',
    PVG:'Asia/Shanghai', TPE:'Asia/Taipei', LHR:'Europe/London',
    CDG:'Europe/Paris', FCO:'Europe/Rome', DUB:'Europe/Dublin',
    KEF:'Atlantic/Reykjavik'
  };

  var MONTHS = { Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12 };

  /* --------------------------------------------------------------- time math */

  // UTC offset (ms) that `tz` was observing at `instant`.
  function tzOffsetMs(instant, tz) {
    var dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    var p = {};
    dtf.formatToParts(instant).forEach(function (part) { p[part.type] = part.value; });
    var hour = p.hour === '24' ? 0 : Number(p.hour);
    var asUTC = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day),
                         hour, Number(p.minute), Number(p.second));
    return asUTC - instant.getTime();
  }

  // Wall-clock time in `tz` -> exact instant. Converges across DST shifts.
  function wallToInstant(y, mo, d, h, mi, tz) {
    var naive = Date.UTC(y, mo - 1, d, h, mi, 0);
    var t = naive - tzOffsetMs(new Date(naive), tz);
    t = naive - tzOffsetMs(new Date(t), tz);
    return new Date(t);
  }

  function parseActId(id) {
    // act-2026-10-02T033600Z
    var m = /^act-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(id || '');
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  }

  function parseStamp(s) {
    // " Oct 01 20:36 "
    var m = /([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(s || '');
    if (!m || !MONTHS[m[1]]) return null;
    return { mo: MONTHS[m[1]], d: +m[2], h: +m[3], mi: +m[4] };
  }

  function parseDuration(s) {
    // "13:59h" / "9:59h" / "26:59h"
    var m = /(\d{1,3}):(\d{2})\s*h/.exec(s || '');
    return m ? (+m[1] * 60 + +m[2]) * 60000 : null;
  }

  // Pick the calendar year for a local wall stamp so the resulting instant
  // lands nearest the known UTC anchor.
  function resolveYear(stamp, anchor, tz) {
    var base = anchor.getUTCFullYear(), best = null, bestDiff = Infinity;
    [base - 1, base, base + 1].forEach(function (y) {
      var inst = wallToInstant(y, stamp.mo, stamp.d, stamp.h, stamp.mi, tz);
      var diff = Math.abs(inst.getTime() - anchor.getTime());
      if (diff < bestDiff) { bestDiff = diff; best = y; }
    });
    return best;
  }

  function zoneFor(station) {
    return (station && STATION_TZ[station.toUpperCase()]) || null;
  }

  // Some activities (reserve blocks) carry no station. Fall back to the
  // roster's dominant station, which is the crew member's base.
  function inferBaseStation(acts) {
    var tally = {}, best = '', bestN = 0;
    acts.forEach(function (a) {
      var st = (a.station || '').toUpperCase();
      if (!st || !STATION_TZ[st]) return;
      tally[st] = (tally[st] || 0) + 1;
      if (tally[st] > bestN) { bestN = tally[st]; best = st; }
    });
    return best;
  }

  /* ------------------------------------------------------------- extraction */

  function txt(el) {
    return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
  }

  // Read a labelled column: a .cds-prop-column whose first .cds-prop is `name`.
  function columnValue(scope, name) {
    var cols = scope.querySelectorAll('.cds-prop-column');
    for (var i = 0; i < cols.length; i++) {
      var props = cols[i].querySelectorAll('.cds-prop');
      if (props.length >= 2 && txt(props[0]).toLowerCase() === name.toLowerCase()) {
        return txt(props[1]);
      }
    }
    return '';
  }

  function overviewLabels(scope) {
    var out = {};
    var names = scope.querySelectorAll('[data-cy="generic-activity-overview-label-name"]');
    for (var i = 0; i < names.length; i++) {
      var wrap = names[i].parentNode;
      var val = wrap && wrap.querySelector('[data-cy="generic-activity-overview-label-value"]');
      if (val) out[txt(names[i])] = txt(val);
    }
    return out;
  }

  function layovers(scope) {
    var out = [];
    var nodes = scope.querySelectorAll('[data-cy="trip-layover"]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var infoEl = node.querySelector('[data-cy="trip-layover-information"]');
      var rest = txt(infoEl);
      // The station sits in a sibling child of the info node; take the node's
      // own text with the info text removed so nesting changes stay harmless.
      var station = txt(node);
      if (rest && station.slice(-rest.length) === rest) {
        station = station.slice(0, -rest.length).trim();
      }
      if (station) out.push({ station: station, rest: rest });
    }
    return out;
  }

  function extractRoster(doc) {
    var acts = [];
    var containers = doc.querySelectorAll('[data-cy="activity"]');

    for (var i = 0; i < containers.length; i++) {
      var c = containers[i];
      var wrap = c.querySelector('[id^="act-"]');
      if (!wrap) continue;
      var utcStart = parseActId(wrap.getAttribute('id'));
      if (!utcStart) continue;

      var startStr = txt(c.querySelector('[data-cy="activity-header-times-start"]'));
      var endStr   = txt(c.querySelector('[data-cy="activity-header-times-end"]'));
      var daysStr  = txt(c.querySelector('[data-cy="days"]'));

      var tripHeader = c.querySelector('app-trip-header');
      var reserve    = c.querySelector('app-reserve-block');
      var personal   = c.querySelector('app-personal-activity');

      var act = {
        id: wrap.getAttribute('id'),
        utcStart: utcStart,
        localStart: parseStamp(startStr),
        localEnd: parseStamp(endStr),
        spanDays: (function () { var m = /\((\d+)d\)/.exec(daysStr); return m ? +m[1] : 1; })(),
        raw: { start: startStr, end: endStr, days: daysStr }
      };

      if (tripHeader) {
        var ov = overviewLabels(c);
        act.kind = 'trip';
        act.trip = txt(tripHeader.querySelector('[data-cy="tripName"]'));
        act.position = columnValue(tripHeader, 'Pos');
        act.station = txt(tripHeader.querySelector('[data-cy="trip-start-station"]'));
        act.layovers = layovers(tripHeader);
        act.credit = ov['CR/TFP'] || '';
        act.blockTime = ov['FAR block time'] || '';
        act.flags = Object.keys(ov).filter(function (k) {
          return k !== 'CR/TFP' && k !== 'FAR block time';
        }).map(function (k) { return k; });
      } else if (reserve) {
        act.kind = 'reserve';
        act.station = columnValue(reserve, 'Stn');
        act.blocks = [];
        var codeNodes = reserve.querySelectorAll('[data-cy="reserve-block-activity-code"]');
        for (var j = 0; j < codeNodes.length; j++) {
          var col = codeNodes[j].parentNode;
          var props = col ? col.querySelectorAll('.cds-prop') : [];
          act.blocks.push({
            code: txt(codeNodes[j]),
            durationMs: parseDuration(props.length > 1 ? txt(props[1]) : '')
          });
        }
        act.code = act.blocks.length ? act.blocks[0].code : '';
      } else if (personal) {
        act.kind = 'personal';
        var pcols = personal.querySelectorAll('.cds-prop-column');
        var first = pcols.length ? pcols[0].querySelectorAll('.cds-prop') : [];
        act.code = first.length ? txt(first[0]) : '';
        act.durationMs = first.length > 1 ? parseDuration(txt(first[1])) : null;
        act.station = columnValue(personal, 'Stn');
      } else {
        act.kind = 'unknown';
      }

      acts.push(act);
    }

    acts.sort(function (a, b) { return a.utcStart - b.utcStart; });
    return acts;
  }

  /* ------------------------------------------------------- event derivation */

  // Resolve an activity's start/end to exact instants plus its local zone.
  function resolveTimes(act, baseStation) {
    var station = act.station || baseStation || '';
    var known = zoneFor(station);
    var tz = known || 'UTC';
    var startInstant = act.utcStart;
    var year, endInstant = null;

    if (act.localStart && known) {
      year = resolveYear(act.localStart, act.utcStart, tz);
    } else if (act.localStart) {
      year = act.utcStart.getUTCFullYear();
    }

    if (act.localEnd) {
      var endYear = year;
      // roll the year when the end wraps past December
      if (act.localStart) {
        var startKey = act.localStart.mo * 10000 + act.localStart.d * 100 + act.localStart.h;
        var endKey = act.localEnd.mo * 10000 + act.localEnd.d * 100 + act.localEnd.h;
        if (endKey < startKey) endYear = year + 1;
      }
      if (known) {
        endInstant = wallToInstant(endYear, act.localEnd.mo, act.localEnd.d,
                                   act.localEnd.h, act.localEnd.mi, tz);
      } else {
        // fall back: reuse the offset observed at start
        var offAtStart = act.localStart
          ? Date.UTC(year, act.localStart.mo - 1, act.localStart.d,
                     act.localStart.h, act.localStart.mi) - act.utcStart.getTime()
          : 0;
        endInstant = new Date(Date.UTC(endYear, act.localEnd.mo - 1, act.localEnd.d,
                                       act.localEnd.h, act.localEnd.mi) - offAtStart);
      }
    }

    // Durations are authoritative when we have them and no usable end.
    if (!endInstant && act.durationMs) {
      endInstant = new Date(startInstant.getTime() + act.durationMs);
    }
    if (!endInstant) {
      endInstant = new Date(startInstant.getTime() + 3600000);
    }
    return { tz: tz, tzKnown: !!known, year: year, start: startInstant, end: endInstant };
  }

  function resolveAllDay(style, startInstant, endInstant) {
    if (style.allDay === true) return true;
    if (style.allDay === 'auto') {
      return (endInstant.getTime() - startInstant.getTime()) >= FULL_DAY_MS;
    }
    return false;
  }

  function codeStyle(code) {
    var c = CODES[(code || '').toUpperCase()];
    return c || CODE_DEFAULT;
  }

  // Turn activities into calendar events. Reserve spans explode per day.
  function buildEvents(acts, opts) {
    opts = opts || {};
    var events = [];
    var baseStation = opts.baseStation || inferBaseStation(acts);

    acts.forEach(function (act) {
      var t = resolveTimes(act, baseStation);

      if (act.kind === 'trip') {
        if (opts.includeTrips === false) return;
        var parts = [];
        if (act.position) parts.push(act.position);
        if (act.spanDays) parts.push(act.spanDays + 'd');
        var dest = act.layovers && act.layovers.length
          ? act.layovers.map(function (l) { return l.station; }).join('-')
          : '';
        var summary = 'Trip ' + act.trip + (dest ? ' · ' + dest : '') +
                      (parts.length ? ' (' + parts.join(', ') + ')' : '');
        var desc = [];
        if (act.position) desc.push('Position: ' + act.position);
        if (act.station) desc.push('Report: ' + act.station);
        if (act.layovers && act.layovers.length) {
          desc.push('Layovers: ' + act.layovers.map(function (l) {
            return l.station + (l.rest ? ' ' + l.rest : '');
          }).join(', '));
        }
        if (act.credit) desc.push('CR/TFP: ' + act.credit);
        if (act.blockTime) desc.push('FAR block time: ' + act.blockTime);
        if (act.flags && act.flags.length) desc.push(act.flags.join(', '));
        events.push({
          uidKey: 'trip-' + act.trip + '-' + act.id,
          summary: summary,
          location: act.station || '',
          description: desc.join('\n'),
          start: t.start, end: t.end, tz: t.tz, tzKnown: t.tzKnown,
          allDay: false, busy: 'BUSY', kind: 'trip'
        });
        return;
      }

      if (act.kind === 'reserve') {
        var blocks = act.blocks && act.blocks.length ? act.blocks : [{ code: act.code, durationMs: null }];
        blocks.forEach(function (b, idx) {
          var style = codeStyle(b.code);
          if (!style.include) return;
          // each block starts at the span's wall-clock start, idx days later
          var s = new Date(t.start.getTime());
          var startWallYear = t.year, ls = act.localStart;
          if (ls && t.tzKnown) {
            s = wallToInstant(startWallYear, ls.mo, ls.d + idx, ls.h, ls.mi, t.tz);
          } else {
            s = new Date(t.start.getTime() + idx * 86400000);
          }
          var e = b.durationMs ? new Date(s.getTime() + b.durationMs)
                               : new Date(s.getTime() + 86400000);
          events.push(applyTitleOverride({
            uidKey: 'res-' + (b.code || 'BLK') + '-' + act.id + '-' + idx,
            summary: (style.label ? style.label : b.code) +
                     (style.label && b.code && style.label !== b.code ? ' (' + b.code + ')' : ''),
            location: act.station || baseStation || '',
            description: 'Roster code: ' + b.code,
            start: s, end: e, tz: t.tz, tzKnown: t.tzKnown,
            allDay: resolveAllDay(style, s, e), busy: style.busy || 'BUSY', kind: 'reserve'
          }, b.code));
        });
        return;
      }

      if (act.kind === 'personal') {
        var st = codeStyle(act.code);
        if (!st.include) return;
        events.push(applyTitleOverride({
          uidKey: 'per-' + (act.code || 'ACT') + '-' + act.id,
          summary: (st.label ? st.label : act.code) +
                   (st.label && act.code && st.label !== act.code ? ' (' + act.code + ')' : ''),
          location: act.station || baseStation || '',
          description: 'Roster code: ' + act.code,
          start: t.start, end: t.end, tz: t.tz, tzKnown: t.tzKnown,
          allDay: resolveAllDay(st, t.start, t.end), busy: st.busy || 'BUSY', kind: 'personal'
        }, act.code));
        return;
      }

      events.push({
        uidKey: 'unk-' + act.id,
        summary: 'Roster activity',
        location: act.station || '',
        description: 'Unrecognised roster activity (' + act.id + ')',
        start: t.start, end: t.end, tz: t.tz, tzKnown: t.tzKnown,
        allDay: false, busy: 'BUSY', kind: 'unknown'
      });
    });

    return events;
  }

  /* -------------------------------------------------------------- ICS output */

  function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = '0' + n; return n; }

  function utcStamp(d) {
    return d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + 'T' +
           pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  }

  function dateStampInZone(d, tz) {
    var dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit'
    });
    return dtf.format(d).replace(/-/g, '');
  }

  // yyyymmdd for an instant at a known UTC offset in minutes, where
  // local = UTC + offset (the convention the roster's own offsets use).
  // Independent of the machine's timezone, unlike dateStampInZone's fallback.
  function stampFromOffset(d, offsetMin) {
    var t = new Date(d.getTime() + (offsetMin || 0) * 60000);
    return t.getUTCFullYear() + pad(t.getUTCMonth() + 1) + pad(t.getUTCDate());
  }

  // The day after a yyyymmdd stamp. An all-day DTEND is exclusive.
  function nextDayStamp(stamp) {
    var n = new Date(Date.UTC(+stamp.slice(0, 4), +stamp.slice(4, 6) - 1,
                              +stamp.slice(6, 8) + 1));
    return n.getUTCFullYear() + pad(n.getUTCMonth() + 1) + pad(n.getUTCDate());
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function fold(line) {
    // RFC 5545: fold at 75 octets. Count bytes, break on safe boundaries.
    var out = [], cur = '', bytes = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      var b = unescape(encodeURIComponent(ch)).length;
      if (bytes + b > 73) { out.push(cur); cur = ' '; bytes = 1; }
      cur += ch; bytes += b;
    }
    out.push(cur);
    return out.join('\r\n');
  }

  function buildICS(events, opts) {
    opts = opts || {};
    var dtstamp = utcStamp(opts.now || new Date());
    var seq = opts.sequence == null ? 0 : opts.sequence;
    var domain = opts.uidDomain || 'roster-exporter.local';
    var scope = opts.uidScope ? String(opts.uidScope) : 'crew';

    var L = [];
    L.push('BEGIN:VCALENDAR');
    L.push('VERSION:2.0');
    L.push('PRODID:' + esc(opts.prodId || '-//Roster Exporter//Crew Access//EN'));
    L.push('CALSCALE:GREGORIAN');
    L.push('METHOD:PUBLISH');
    L.push('X-WR-CALNAME:' + esc(opts.calendarName || 'Crew Roster'));
    L.push('X-WR-TIMEZONE:' + esc(opts.displayTz || 'America/Los_Angeles'));

    events.forEach(function (ev) {
      var uid = scope + '-' + ev.uidKey + '@' + domain;
      L.push('BEGIN:VEVENT');
      L.push('UID:' + esc(uid));
      L.push('DTSTAMP:' + dtstamp);
      // Per-entry revision when the caller tracked one, so an entry that did
      // not change is not announced as a new revision. Falls back to the
      // export-wide sequence.
      L.push('SEQUENCE:' + (ev.sequence == null ? seq : ev.sequence));
      // Set only on entries that actually changed: a client honouring iTIP
      // treats a higher SEQUENCE plus a newer LAST-MODIFIED as an update.
      if (ev.lastModified) L.push('LAST-MODIFIED:' + utcStamp(new Date(ev.lastModified)));

      if (ev.allDay) {
        // DTEND is exclusive: the day after the last day the activity covers.
        // The covered days must be read at the activity's own station, not on
        // whatever machine is exporting, or a whole day lands on two dates.
        var d0, d1, lastInstant = new Date(ev.end.getTime() - 60000);
        if (ev.tz) {
          // Page fallback: the station's IANA zone was resolved.
          d0 = dateStampInZone(ev.start, ev.tz);
          d1 = nextDayStamp(dateStampInZone(lastInstant, ev.tz));
        } else if (ev._offsetStart != null) {
          // API path: each activity carries the UTC offset in force at its
          // own station, so no timezone table is needed.
          d0 = stampFromOffset(ev.start, ev._offsetStart);
          d1 = nextDayStamp(stampFromOffset(lastInstant,
                 ev._offsetEnd == null ? ev._offsetStart : ev._offsetEnd));
        } else {
          // Neither known: read in the exporting machine's zone, as before.
          d0 = dateStampInZone(ev.start, undefined);
          d1 = nextDayStamp(dateStampInZone(lastInstant, undefined));
        }
        L.push('DTSTART;VALUE=DATE:' + d0);
        L.push('DTEND;VALUE=DATE:' + d1);
      } else {
        L.push('DTSTART:' + utcStamp(ev.start));
        L.push('DTEND:' + utcStamp(ev.end));
      }

      L.push(fold('SUMMARY:' + esc(ev.summary)));
      if (ev.location) L.push(fold('LOCATION:' + esc(ev.location)));
      if (ev.description) L.push(fold('DESCRIPTION:' + esc(ev.description)));
      L.push('TRANSP:' + (ev.busy === 'FREE' ? 'TRANSPARENT' : 'OPAQUE'));
      L.push('STATUS:' + (ev.cancelled ? 'CANCELLED' : 'CONFIRMED'));
      L.push('X-ROSTER-KIND:' + esc(ev.kind || ''));
      L.push('END:VEVENT');
    });

    L.push('END:VCALENDAR');
    return L.join('\r\n') + '\r\n';
  }

  /* ----------------------------------------------------------------- exports */

  var API = {
    CODES: CODES,
    STATION_TZ: STATION_TZ,
    extractRoster: extractRoster,
    inferBaseStation: inferBaseStation,
    buildEvents: buildEvents,
    buildICS: buildICS,
    resolveAllDay: resolveAllDay,
    resolveTimes: resolveTimes,
    _internals: { tzOffsetMs: tzOffsetMs, wallToInstant: wallToInstant, parseActId: parseActId,
                  parseStamp: parseStamp, parseDuration: parseDuration, fold: fold }
  };

  global.RosterCore = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);

/* Roster JSON -> calendar events.
   Consumes the response of GET /access/rs/crew/roster/v1, which carries the
   full nested structure the roster page only paints when you expand a trip.
   Pure; no network, no DOM, no mutation. */
(function (global) {
  'use strict';

  // Which layers of detail become calendar events.
  var LAYERS = {
    trip: false,       // the pairing itself, report -> release. Off: the legs,
                       // layovers and ground duties already cover the trip.
    legs: true,        // individual flights
    layovers: true,    // layovers, with hotel and transport
    groundTasks: true,  // airport standby and similar in-trip duties
    briefings: false,  // report/debrief as events of their own
    offDuty: true,     // days off and traded days
    reserve: true,     // reserve / standby days
    tripAllDayBanner: false, // an extra all-day bar per trip

    // Fellow crew are other people, and a published feed URL is unlisted
    // rather than private. When on, names are reduced to first name plus
    // surname initial, and seniority numbers and crew IDs are never emitted.
    // Set to false to leave crew out altogether.
    crewNames: true
  };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // Wall-clock time at the activity's own station, from the UTC instant plus
  // the offset the roster supplies. No timezone database needed.
  function localHM(iso, offsetMin) {
    var t = new Date(iso).getTime() + (offsetMin || 0) * 60000;
    var d = new Date(t);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  }

  function localDM(iso, offsetMin) {
    var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    var t = new Date(iso).getTime() + (offsetMin || 0) * 60000;
    var d = new Date(t);
    return MON[d.getUTCMonth()] + ' ' + pad2(d.getUTCDate());
  }

  function dayKey(iso, offsetMin) {
    var t = new Date(iso).getTime() + (offsetMin || 0) * 60000;
    var d = new Date(t);
    return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate());
  }

  function hm(minutes) {
    if (minutes == null) return '';
    var n = Math.abs(minutes);
    return (minutes < 0 ? '-' : '') + Math.floor(n / 60) + ':' + pad2(n % 60);
  }

  function attr(activity, name) {
    var list = (activity && activity.customAttributes) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === name) {
        var a = list[i];
        if (a.floatValue != null) return a.floatValue;
        if (a.intValue != null) return a.intValue;
        if (a.boolValue != null) return a.boolValue;
        if (a.stringValue != null) return a.stringValue;
        if (a.dateTimeValue != null) return a.dateTimeValue;
      }
    }
    return null;
  }


  // Applies the shared TITLE_OVERRIDE table (see top of file) to a built event.
  function applyTitleOverride(ev, code) {
    var T = global.RosterTitles;
    return T ? T.apply(ev, code) : ev;
  }

  function codeOf(a) {
    var c = a && a.activityCode;
    if (!c) return { id: '', description: '', group: '' };
    if (typeof c === 'string') return { id: c, description: '', group: '' };
    return { id: c.id || '', description: c.description || '', group: c.group || '' };
  }

  function descend(a, type, out) {
    if (a.type === type) out.push(a);
    var kids = a.activities || [];
    for (var i = 0; i < kids.length; i++) descend(kids[i], type, out);
    return out;
  }

  function flightName(leg) {
    var carrier = (leg.carrier || '').trim();
    var num = leg.flightNumber;
    var suffix = (leg.opSuffix || '').trim();
    if (num == null) return 'Flight';
    return carrier + num + (suffix ? suffix : '');
  }

  // Crew are shown as first name plus the initial of the surname. Seniority
  // numbers and crew IDs are never emitted: a crew ID is an employee number,
  // so it is not used even as a fallback.
  function abbreviateCrew(c) {
    var given = String(c.givenNames || '').trim().split(/\s+/)[0] || '';
    var sur = String(c.surname || '').trim();
    var initial = sur ? sur.charAt(0).toUpperCase() + '.' : '';
    return [given, initial].filter(Boolean).join(' ');
  }

  function crewLine(leg) {
    var crew = leg.assignedCrew || [];
    if (!crew.length) return '';
    return crew.map(function (c) {
      var name = abbreviateCrew(c);
      if (!name) return c.position || '';
      return (c.position ? c.position + ' ' : '') + name;
    }).filter(Boolean).join(', ');
  }

  /* ------------------------------------------------------------ event makers */

  function tripEvent(trip, opts) {
    var key = trip.key || {};
    var name = key.name || attr(trip, 'trip_name') || 'Trip';
    var role = key.role || '';
    var days = trip.days || null;

    var layovers = descend(trip, 'layover', []);
    var route = layovers.map(function (l) { return l.startStation; })
                        .filter(function (s, i, arr) { return s && arr.indexOf(s) === i; })
                        .join('-');

    var legs = descend(trip, 'flight-leg', []);
    var bits = [];
    if (role) bits.push(role);
    if (days) bits.push(days + 'd');

    var desc = [];
    desc.push('Report ' + localHM(trip.startTime, trip.startTimeOffset) +
              ' ' + (trip.startStation || '') +
              ' · release ' + localHM(trip.endTime, trip.endTimeOffset) +
              ' ' + (trip.endStation || ''));
    var tfp = attr(trip, 'tfp');
    if (tfp != null) desc.push('CR/TFP: ' + tfp);
    if (trip.blockTimeMinutes != null) desc.push('Block time: ' + hm(trip.blockTimeMinutes));
    if (trip.dutyTimeMinutes != null) desc.push('Duty time: ' + hm(trip.dutyTimeMinutes));
    var nd = attr(trip, 'num_duties');
    if (nd != null) desc.push('Duty periods: ' + nd);
    if (legs.length) desc.push('Legs: ' + legs.map(function (l) {
      return flightName(l) + ' ' + l.startStation + '–' + l.endStation;
    }).join(', '));
    if (trip.fleetType) desc.push('Fleet: ' + trip.fleetType);
    if (trip.endOfLegalRest) {
      desc.push('End of legal rest: ' +
        localDM(trip.endOfLegalRest, trip.endOfLegalRestOffset) + ' ' +
        localHM(trip.endOfLegalRest, trip.endOfLegalRestOffset));
    }

    return {
      uidKey: 'trip-' + name + '-' + (key.dor || dayKey(trip.startTime, trip.startTimeOffset)),
      summary: 'Trip ' + name + (route ? ' · ' + route : '') +
               (bits.length ? ' (' + bits.join(', ') + ')' : ''),
      location: trip.startStation || '',
      description: desc.join('\n'),
      start: new Date(trip.startTime),
      end: new Date(trip.endTime),
      allDay: false,
      busy: 'BUSY',
      kind: 'trip'
    };
  }

  function tripBanner(trip) {
    var ev = tripEvent(trip, {});
    ev.uidKey = 'tripday-' + ev.uidKey;
    ev.allDay = true;
    ev.busy = 'FREE';
    ev.kind = 'trip-banner';
    ev.description = '';
    return ev;
  }

  function legEvent(leg, opts) {
    var fn = flightName(leg);
    var cancelled = !!leg.isCancelled;
    var desc = [];

    desc.push(leg.startStation + ' ' + localHM(leg.startTime, leg.startTimeOffset) +
              ' → ' + leg.endStation + ' ' + localHM(leg.endTime, leg.endTimeOffset) +
              ' (local)');
    if (leg.scheduledStartTime &&
        leg.scheduledStartTime !== leg.startTime) {
      desc.push('Scheduled ' + localHM(leg.scheduledStartTime, leg.startTimeOffset) +
                ' → ' + localHM(leg.scheduledEndTime, leg.endTimeOffset));
    }
    if (leg.statusLabel) desc.push(leg.statusLabel);
    if (leg.blockTimeMinutes != null) desc.push('Block: ' + hm(leg.blockTimeMinutes));
    if (leg.departureGate) desc.push('Gate: ' + leg.departureGate);
    if (leg.aircraftType || leg.tail) {
      desc.push('Aircraft: ' + [leg.aircraftType, leg.tail].filter(Boolean).join(' / '));
    }
    if (leg.role && leg.role.id) {
      desc.push('Position: ' + leg.role.id + (leg.role.isPassive ? ' (deadhead)' : ''));
    }
    if (opts.crewNames) {
      var cl = crewLine(leg);
      if (cl) desc.push('Crew: ' + cl);
    }
    if (cancelled) desc.unshift('CANCELLED');

    return {
      uidKey: 'leg-' + fn + '-' + leg.startStation + '-' +
              dayKey(leg.startTime, leg.startTimeOffset),
      summary: (cancelled ? '✘ ' : '') + fn + ' ' +
               leg.startStation + '→' + leg.endStation +
               (leg.role && leg.role.isPassive ? ' (DH)' : ''),
      location: leg.startStation + (leg.departureGate ? ' ' + leg.departureGate : ''),
      description: desc.join('\n'),
      start: new Date(leg.startTime),
      end: new Date(leg.endTime),
      allDay: false,
      busy: cancelled ? 'FREE' : 'BUSY',
      kind: 'leg'
    };
  }

  function layoverEvent(lay, opts, variant) {
    var h = lay.hotel || null;
    var desc = [];
    desc.push('Rest: ' + hm(lay.durationMinutes));

    if (h) {
      if (h.name) desc.push(h.name);
      var addr = [h.street, h.city, h.state, h.postalCode].filter(Boolean).join(', ');
      if (addr) desc.push(addr);
      if (h.phone) desc.push('Hotel: ' + h.phone);
      ['transportToHotel', 'transportFromHotel'].forEach(function (k) {
        var t = h[k];
        if (!t) return;
        var label = k === 'transportToHotel' ? 'To hotel' : 'From hotel';
        var line = label + ': ' + (t.name || '');
        if (t.transportPickupTime) line += ' · pickup ' + t.transportPickupTime;
        if (t.transportTravelTime) line += ' (' + t.transportTravelTime + ')';
        if (t.phone) line += ' · ' + t.phone;
        desc.push(line);
      });
    }

    var where = lay.startStation || '';
    // A forced hotel sits inside a duty period on a long sit; it is not rest
    // between duties, so it does not get called a layover.
    var isForced = variant === 'forced-hotel';
    if (isForced) desc[0] = 'Sit: ' + hm(lay.durationMinutes) +
      ' (hotel during duty, not a layover)';
    return {
      uidKey: (isForced ? 'fh-' : 'lay-') + where + '-' +
              dayKey(lay.startTime, lay.startTimeOffset),
      summary: (isForced ? 'Hotel ' : 'Layover ') + where +
               (h && h.name ? ' · ' + h.name : ''),
      location: h && (h.street || h.city)
        ? [h.name, h.street, h.city, h.state].filter(Boolean).join(', ')
        : where,
      description: desc.join('\n'),
      start: new Date(lay.startTime),
      end: new Date(lay.endTime),
      allDay: false,
      busy: 'FREE',
      kind: isForced ? 'forced-hotel' : 'layover'
    };
  }

  function groundTaskEvent(g, opts) {
    var c = codeOf(g);
    var label = c.description || c.id || 'Ground duty';
    return applyTitleOverride({
      uidKey: 'gt-' + (c.id || 'TASK') + '-' + g.startStation + '-' +
              dayKey(g.startTime, g.startTimeOffset),
      summary: label + (c.id && c.description ? ' (' + c.id + ')' : '') +
               (g.startStation ? ' · ' + g.startStation : ''),
      location: g.startStation || '',
      description: ['Roster code: ' + (c.id || '?'),
                    c.group ? 'Group: ' + c.group : '',
                    g.startStation + ' ' + localHM(g.startTime, g.startTimeOffset) +
                    ' – ' + localHM(g.endTime, g.endTimeOffset) + ' (local)'
                   ].filter(Boolean).join('\n'),
      start: new Date(g.startTime),
      end: new Date(g.endTime),
      allDay: false,
      busy: 'BUSY',
      kind: 'ground-task'
    }, c.id);
  }

  function briefingEvent(b, which) {
    return {
      uidKey: (which === 'briefing' ? 'brf-' : 'dbf-') + b.startStation + '-' +
              dayKey(b.startTime, b.startTimeOffset) + '-' + (b.dutyId || 0),
      summary: (which === 'briefing' ? 'Report' : 'Debrief') +
               (b.startStation ? ' ' + b.startStation : ''),
      location: b.startStation || '',
      description: hm(b.durationMinutes) + ' · ' +
                   localHM(b.startTime, b.startTimeOffset) + '–' +
                   localHM(b.endTime, b.endTimeOffset) + ' (local)',
      start: new Date(b.startTime),
      end: new Date(b.endTime),
      allDay: false,
      busy: 'BUSY',
      kind: which
    };
  }

  // A standalone day: day off, traded day, reserve window, training.
  function personalEvent(a, prefix) {
    var c = codeOf(a);
    var label = c.description || c.id || 'Roster activity';
    var whole = !!a.isWholeDayActivity || (a.durationMinutes || 0) >= 23 * 60;
    var free = !!a.isOffDuty;

    var ev = {
      uidKey: prefix + '-' + (c.id || 'ACT') + '-' +
              dayKey(a.startTime, a.startTimeOffset),
      summary: label + (c.id && c.description ? ' (' + c.id + ')' : ''),
      location: a.startStation || '',
      description: ['Roster code: ' + (c.id || '?'),
                    c.group ? 'Group: ' + c.group : '',
                    whole ? '' : localHM(a.startTime, a.startTimeOffset) + '–' +
                      localHM(a.endTime, a.endTimeOffset) + ' (local)'
                   ].filter(Boolean).join('\n'),
      start: new Date(a.startTime),
      end: new Date(a.endTime),
      allDay: whole,
      busy: free ? 'FREE' : 'BUSY',
      kind: a.isStandby ? 'reserve' : (free ? 'off' : 'duty'),
      _offsetStart: a.startTimeOffset,
      _offsetEnd: a.endTimeOffset
    };

    return applyTitleOverride(ev, c.id);
  }

  /* --------------------------------------------------------------- pipeline */

  function buildEvents(payload, options) {
    var opts = {};
    Object.keys(LAYERS).forEach(function (k) { opts[k] = LAYERS[k]; });
    if (options) Object.keys(options).forEach(function (k) { opts[k] = options[k]; });

    var entity = (payload && payload.entity) ? payload.entity : payload;
    var acts = (entity && entity.activities) || [];
    var events = [];
    var unknown = [];

    acts.forEach(function (a) {
      if (a.type === 'trip') {
        if (opts.trip) events.push(tripEvent(a, opts));
        if (opts.tripAllDayBanner) events.push(tripBanner(a));
        if (opts.legs) descend(a, 'flight-leg', []).forEach(function (l) {
          events.push(legEvent(l, opts));
        });
        if (opts.layovers) {
          descend(a, 'layover', []).forEach(function (l) {
            events.push(layoverEvent(l, opts, 'layover'));
          });
          descend(a, 'forced-hotel', []).forEach(function (l) {
            events.push(layoverEvent(l, opts, 'forced-hotel'));
          });
        }
        if (opts.groundTasks) descend(a, 'ground-task', []).forEach(function (g) {
          events.push(groundTaskEvent(g, opts));
        });
        if (opts.briefings) {
          descend(a, 'briefing', []).forEach(function (b) { events.push(briefingEvent(b, 'briefing')); });
          descend(a, 'debriefing', []).forEach(function (b) { events.push(briefingEvent(b, 'debriefing')); });
        }
        return;
      }

      if (a.type === 'reserve-block') {
        if (!opts.reserve) return;
        var kids = a.activities || [];
        if (kids.length) {
          kids.forEach(function (k) { events.push(personalEvent(k, 'rsv')); });
        } else {
          events.push(personalEvent(a, 'rsv'));
        }
        return;
      }

      if (a.type === 'personal-activity') {
        var c = codeOf(a);
        var isOff = !!a.isOffDuty;
        if (isOff && !opts.offDuty) return;
        if (a.isStandby && !opts.reserve) return;
        events.push(personalEvent(a, 'pa'));
        return;
      }

      unknown.push(a);
    });

    events.sort(function (x, y) { return x.start - y.start; });
    return { events: events, unknown: unknown, crewId: entity && entity.crewId };
  }

  // Every distinct code the payload mentions, with the airline's own wording.
  function codeDictionary(payload) {
    var entity = (payload && payload.entity) ? payload.entity : payload;
    var acts = (entity && entity.activities) || [];
    var seen = {};
    function walk(a) {
      var c = codeOf(a);
      if (c.id) seen[c.id] = { id: c.id, group: c.group, description: c.description };
      (a.activities || []).forEach(walk);
    }
    acts.forEach(walk);
    return seen;
  }

  global.RosterJSON = {
    LAYERS: LAYERS,
    buildEvents: buildEvents,
    codeDictionary: codeDictionary,
    _internals: { localHM: localHM, dayKey: dayKey, hm: hm, attr: attr,
                  descend: descend, abbreviateCrew: abbreviateCrew, crewLine: crewLine }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RosterJSON;
})(typeof window !== 'undefined' ? window : globalThis);

/* Feed publishing: push the generated .ics to a secret GitHub Gist so iOS
   Calendar can subscribe to it.

   Network policy, enforced below in `request()`:
     - Mutating methods (anything but GET/HEAD) are permitted ONLY against
       api.github.com. Any other host throws before a request is made.
     - crewaccess.alaskaair.com is never a mutation target, by construction.
*/
(function (global) {
  'use strict';

  var GH_API = 'https://api.github.com';
  var MUTABLE_HOSTS = ['api.github.com'];
  var FILENAME = 'roster.ics';

  var K_TOKEN = 'rosterExporter.ghToken';
  var K_GIST = 'rosterExporter.gistId';
  var K_OWNER = 'rosterExporter.gistOwner';
  var K_HASH = 'rosterExporter.lastHash';

  /* ------------------------------------------------- credential storage */

  // Prefer the userscript extension's own storage: unlike localStorage it is
  // not readable by scripts running on the page.
  var Store = (function () {
    var hasSyncGM = typeof global.GM_setValue === 'function' &&
                    typeof global.GM_getValue === 'function';
    var hasAsyncGM = global.GM && typeof global.GM.setValue === 'function' &&
                     typeof global.GM.getValue === 'function';

    function get(key) {
      try {
        if (hasSyncGM) return Promise.resolve(global.GM_getValue(key, null));
        if (hasAsyncGM) return Promise.resolve(global.GM.getValue(key, null));
        return Promise.resolve(global.localStorage.getItem(key));
      } catch (e) { return Promise.resolve(null); }
    }
    function set(key, val) {
      try {
        if (hasSyncGM) { global.GM_setValue(key, val); return Promise.resolve(); }
        if (hasAsyncGM) return Promise.resolve(global.GM.setValue(key, val));
        global.localStorage.setItem(key, val);
        return Promise.resolve();
      } catch (e) { return Promise.resolve(); }
    }
    function del(key) {
      try {
        if (hasSyncGM && typeof global.GM_deleteValue === 'function') {
          global.GM_deleteValue(key); return Promise.resolve();
        }
        if (hasAsyncGM && global.GM.deleteValue) return Promise.resolve(global.GM.deleteValue(key));
        global.localStorage.removeItem(key);
        return Promise.resolve();
      } catch (e) { return Promise.resolve(); }
    }
    return {
      get: get, set: set, del: del,
      // true when we had to fall back to page-readable storage
      isPageReadable: !hasSyncGM && !hasAsyncGM
    };
  })();

  /* --------------------------------------------------------- networking */

  function hostOf(url) {
    try { return new URL(url, global.location ? global.location.href : undefined).host; }
    catch (e) { return ''; }
  }

  // GM_xmlhttpRequest, when the userscript manager provides it, is made by the
  // extension rather than the page. That means it is unaffected by the page's
  // Content-Security-Policy and by CORS, which matters because an airline
  // portal may well restrict connect-src. Shaped to look like a fetch
  // Response so callers need not care which path was taken.
  function gmRequest(url, opts) {
    var gm = global.GM_xmlhttpRequest ||
             (global.GM && global.GM.xmlHttpRequest) || null;
    if (!gm) return null;
    return new Promise(function (resolve, reject) {
      gm({
        method: (opts.method || 'GET').toUpperCase(),
        url: url,
        headers: opts.headers || {},
        data: opts.body,
        onload: function (r) {
          var status = r.status || 0;
          resolve({
            ok: status >= 200 && status < 300,
            status: status,
            text: function () { return Promise.resolve(r.responseText || ''); }
          });
        },
        onerror: function () { reject(new Error('Network request to ' + hostOf(url) + ' failed.')); },
        ontimeout: function () { reject(new Error('Network request to ' + hostOf(url) + ' timed out.')); },
        onabort: function () { reject(new Error('Network request was aborted.')); }
      });
    });
  }

  function request(url, opts) {
    opts = opts || {};
    var method = (opts.method || 'GET').toUpperCase();
    var host = hostOf(url);

    // The allowlist is checked before either transport is chosen, so it
    // cannot be bypassed by whichever path is taken below.
    if (method !== 'GET' && method !== 'HEAD') {
      if (MUTABLE_HOSTS.indexOf(host) === -1) {
        return Promise.reject(new Error(
          'Blocked: ' + method + ' is only permitted to ' + MUTABLE_HOSTS.join(', ') +
          ', refused for ' + (host || 'unknown host')));
      }
    }

    if (!opts.forceFetch) {
      var viaGM = gmRequest(url, opts);
      if (viaGM) return viaGM;
    }

    return fetch(url, opts).catch(function (err) {
      // A page-context fetch to another origin is the thing a restrictive CSP
      // blocks, and the browser reports it only as a generic failure.
      throw new Error('Could not reach ' + (host || 'the server') +
        '. If this persists, the page may be blocking outbound requests; ' +
        'granting the script GM_xmlhttpRequest avoids that. (' +
        (err && err.message ? err.message : err) + ')');
    });
  }

  function ghHeaders(token) {
    return {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token
    };
  }

  // Keep token values out of thrown messages, but always surface GitHub's own.
  function ghMessage(body) {
    try { return (JSON.parse(body) || {}).message || ''; } catch (e) { return ''; }
  }

  function ghError(status, body, via, scheme) {
    var msg = ghMessage(body);
    var where = ' [via ' + (via || '?') + ', ' + (scheme || '?') + ']';

    if (status === 401) {
      // GitHub distinguishes these two, and they mean opposite things.
      if (/requires authentication/i.test(msg)) {
        return new Error('GitHub saw no credentials (401 "' + msg + '")' + where +
          '. The token was not delivered rather than rejected \u2014 the ' +
          'Authorization header is being dropped in transit.');
      }
      return new Error('GitHub rejected the token (401' +
        (msg ? ' "' + msg + '"' : '') + ')' + where +
        '. Check it was copied whole, has not been revoked, and is a classic ' +
        'token with the gist scope.');
    }
    if (status === 403) {
      return new Error('GitHub refused the request (403' + (msg ? ' "' + msg + '"' : '') +
        ')' + where + '. A fine-grained token cannot create gists \u2014 use a ' +
        'classic token with the gist scope.');
    }
    if (status === 404) {
      return new Error('Not found (404' + (msg ? ' "' + msg + '"' : '') + ')' + where +
        '. Either the gist was deleted, or the token lacks the gist scope.');
    }
    return new Error('GitHub error ' + status + (msg ? ': ' + msg : '') + where);
  }

  // Which (transport, auth scheme) combination worked last time, so we only
  // pay for the discovery once.
  var K_WIRE = 'rosterExporter.wire';
  var wire = null;

  function headersFor(token, scheme) {
    return {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'Authorization': scheme + ' ' + token
    };
  }

  function attemptOrder() {
    var haveGM = !!(global.GM_xmlhttpRequest || (global.GM && global.GM.xmlHttpRequest));
    var order = [];
    if (wire) order.push(wire);
    // Bearer is the documented scheme; `token` is the older one classic PATs
    // also accept. Try both on each transport before giving up, because a
    // dropped header and a rejected token both surface as 401.
    [haveGM ? 'extension' : null, 'page'].forEach(function (via) {
      if (!via) return;
      ['Bearer', 'token'].forEach(function (scheme) {
        order.push({ via: via, scheme: scheme });
      });
    });
    // de-duplicate, preserving order
    var seen = {}, out = [];
    order.forEach(function (c) {
      var k = c.via + '|' + c.scheme;
      if (!seen[k]) { seen[k] = 1; out.push(c); }
    });
    return out;
  }

  function once(path, method, payload, token, combo) {
    return request(GH_API + path, {
      method: method,
      headers: headersFor(token, combo.scheme),
      body: payload ? JSON.stringify(payload) : undefined,
      forceFetch: combo.via === 'page'
    }).then(function (r) {
      return r.text().then(function (text) {
        return { ok: r.ok, status: r.status, text: text, combo: combo };
      });
    });
  }

  // A 401 means the request was not authenticated, so it had no effect and is
  // safe to retry on another wire. Any other status is final.
  function ghJSON(path, method, payload, token) {
    var combos = attemptOrder();
    var lastErr = null;

    function step(i) {
      if (i >= combos.length) {
        return Promise.reject(lastErr || new Error('Could not authenticate with GitHub.'));
      }
      return once(path, method, payload, token, combos[i]).then(function (res) {
        if (res.ok) {
          if (!wire || wire.via !== res.combo.via || wire.scheme !== res.combo.scheme) {
            wire = res.combo;
            Store.set(K_WIRE, JSON.stringify(wire));
          }
          return res.text ? JSON.parse(res.text) : {};
        }
        var err = ghError(res.status, res.text, res.combo.via, res.combo.scheme);
        if (res.status === 401) { lastErr = err; return step(i + 1); }
        throw err;
      }, function (netErr) {
        lastErr = netErr;
        return step(i + 1);
      });
    }
    return step(0);
  }

  // Unauthenticated-shape probe used by the Test token button.
  function testToken(token) {
    return ghJSON('/user', 'GET', null, token).then(function (u) {
      return { login: u && u.login, via: wire };
    });
  }

  /* -------------------------------------------------------------- hashing */

  // Hash the calendar's substance, ignoring fields that change on every
  // build, so an unchanged roster does not trigger a republish.
  function contentHash(ics) {
    var stripped = ics.split('\r\n').filter(function (l) {
      return !/^(DTSTAMP|SEQUENCE|PRODID):/.test(l);
    }).join('\n');
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < stripped.length; i++) {
      var c = stripped.charCodeAt(i);
      h1 ^= c; h1 = (h1 * 16777619) >>> 0;
      h2 = ((h2 << 5) + h2 + c) >>> 0;
    }
    return ('00000000' + h1.toString(16)).slice(-8) +
           ('00000000' + h2.toString(16)).slice(-8);
  }

  /* --------------------------------------------------------------- feed */

  function rawUrl(owner, gistId) {
    return 'https://gist.githubusercontent.com/' + owner + '/' + gistId +
           '/raw/' + FILENAME;
  }

  Store.get(K_WIRE).then(function (v) {
    if (!v) return;
    try { var w = JSON.parse(v); if (w && w.via && w.scheme) wire = w; } catch (e) {}
  });

  function config() {
    return Promise.all([
      Store.get(K_TOKEN), Store.get(K_GIST), Store.get(K_OWNER), Store.get(K_HASH)
    ]).then(function (v) {
      return {
        token: v[0] || null,
        gistId: v[1] || null,
        owner: v[2] || null,
        lastHash: v[3] || null,
        configured: !!(v[0]),
        connected: !!(v[0] && v[1] && v[2]),
        url: (v[1] && v[2]) ? rawUrl(v[2], v[1]) : null
      };
    });
  }

  function saveToken(token) { return Store.set(K_TOKEN, token); }

  function disconnect() {
    return Promise.all([Store.del(K_TOKEN), Store.del(K_GIST),
                        Store.del(K_OWNER), Store.del(K_HASH)]);
  }

  // Create the gist on first use, update it thereafter.
  function publish(ics, opts) {
    opts = opts || {};
    var hash = contentHash(ics);

    return config().then(function (cfg) {
      if (!cfg.token) throw new Error('No GitHub token configured.');

      if (cfg.connected && cfg.lastHash === hash && !opts.force) {
        return { changed: false, url: cfg.url, gistId: cfg.gistId, owner: cfg.owner, hash: hash };
      }

      var files = {};
      files[FILENAME] = { content: ics };

      if (!cfg.connected) {
        return ghJSON('/gists', 'POST', {
          description: opts.description || 'Crew roster (auto-published, read-only export)',
          public: false,
          files: files
        }, cfg.token).then(function (g) {
          var owner = (g.owner && g.owner.login) || 'anonymous';
          return Promise.all([
            Store.set(K_GIST, g.id), Store.set(K_OWNER, owner), Store.set(K_HASH, hash)
          ]).then(function () {
            return { changed: true, created: true, url: rawUrl(owner, g.id),
                     gistId: g.id, owner: owner, hash: hash };
          });
        });
      }

      return ghJSON('/gists/' + cfg.gistId, 'PATCH', { files: files }, cfg.token)
        .then(function (g) {
          var owner = (g.owner && g.owner.login) || cfg.owner;
          return Promise.all([Store.set(K_OWNER, owner), Store.set(K_HASH, hash)])
            .then(function () {
              return { changed: true, created: false, url: rawUrl(owner, cfg.gistId),
                       gistId: cfg.gistId, owner: owner, hash: hash };
            });
        });
    });
  }

  global.RosterFeed = {
    config: config,
    saveToken: saveToken,
    disconnect: disconnect,
    publish: publish,
    testToken: testToken,
    wire: function () { return wire; },
    contentHash: contentHash,
    rawUrl: rawUrl,
    tokenStorageIsPageReadable: Store.isPageReadable,
    transport: (global.GM_xmlhttpRequest || (global.GM && global.GM.xmlHttpRequest)) ? 'extension' : 'page',
    _internals: { request: request, hostOf: hostOf, MUTABLE_HOSTS: MUTABLE_HOSTS,
                  Store: Store, gmRequest: gmRequest }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RosterFeed;
})(typeof window !== 'undefined' ? window : globalThis);

/* Roster Exporter UI layer. Read-only with respect to Crew Access:
   it reads the DOM, appends its own fixed-position controls to <body>,
   and performs at most one GET against the same roster endpoint the page
   itself already calls. It never clicks, submits, or mutates page state. */
(function () {
  'use strict';

  var CAL_NAME = 'Crew Roster';
  var LEDGER_KEY = 'rosterExporter.ledger.v1';
  var SCOPE_KEY = 'rosterExporter.scope.v1';

  // Set to false to remove the diagnostics button entirely.
  var ENABLE_API_DUMP = true;

  // Calendar sync (the published gist feed) is deactivated. The RosterFeed
  // module below is left intact and unreferenced: set this to true to bring
  // the feed button and auto-publish back, no other change needed. While it
  // is false, the script never contacts GitHub and never publishes anything;
  // adding to the calendar is a manual action the crew member takes.
  var ENABLE_FEED = false;
  var ROSTER_API = '/access/rs/crew/roster/v1';

  var Core = window.RosterCore;

  /* ------------------------------------------------------------- utilities */

  function readJSON(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* quota */ }
  }

  // A stable, local-only identifier so UIDs are unique to this install
  // without embedding an employee number in the calendar file.
  function scopeId() {
    var s = null;
    try { s = localStorage.getItem(SCOPE_KEY); } catch (e) {}
    if (!s) {
      s = 'r' + Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem(SCOPE_KEY, s); } catch (e) {}
    }
    return s;
  }

  // A short, stable hash of everything that shows on the calendar entry.
  // Any change to title, location, description, times, all-day or free/busy
  // changes the hash, which is what marks the entry as needing an update.
  function contentHash(ev) {
    var parts = [ev.summary, ev.location, ev.description,
                 ev.start && ev.start.toISOString(),
                 ev.end && ev.end.toISOString(),
                 ev.allDay ? 'D' : 'T', ev.busy, ev.tz || '',
                 ev.cancelled ? 'X' : ''].join('\u0001');
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < parts.length; i++) {
      var c = parts.charCodeAt(i);
      h1 = (h1 ^ c) * 16777619 >>> 0;
      h2 = (h2 + c * (i + 1)) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  }

  function loadLedger() {
    var l = readJSON(LEDGER_KEY, null);
    if (!l || typeof l !== 'object') l = { seq: 0, events: [] };
    if (typeof l.seq !== 'number') l.seq = 0;
    if (!Array.isArray(l.events)) l.events = [];
    return l;
  }

  function minimalRecord(ev) {
    return {
      uidKey: ev.uidKey,
      start: ev.start.toISOString(),
      end: ev.end.toISOString(),
      tz: ev.tz,
      allDay: !!ev.allDay,
      summary: ev.summary,
      kind: ev.kind,
      // Carried forward so the next export can tell what changed, and at
      // which revision each entry currently stands.
      hash: ev._hash == null ? contentHash(ev) : ev._hash,
      seq: ev.sequence == null ? 0 : ev.sequence,
      lastModified: ev.lastModified || null
    };
  }

  // uidKey -> previous record, for change detection across exports.
  function ledgerIndex(ledger) {
    var ix = {};
    (ledger.events || []).forEach(function (r) { if (r && r.uidKey) ix[r.uidKey] = r; });
    return ix;
  }

  /* ----------------------------------------------------------- feed state */

  var Feed = window.RosterFeed;
  var feedCfg = null;          // last known feed configuration
  var autoPublishDone = false; // once per page load
  var showTokenEntry = false;  // reveal the token field in the connected panel
  var lastICS = null;          // most recent build, for the optional share
  var shareBtn = null;

  function refreshFeedCfg() {
    return Feed.config().then(function (c) { feedCfg = c; return c; });
  }

  /* ------------------------------------------------------------------- UI */

  var host = null, statusEl = null, panelEl = null;

  function styleTag() {
    if (document.getElementById('rx-style')) return;
    var st = document.createElement('style');
    st.id = 'rx-style';
    st.textContent = [
      '#rx-host{position:fixed;right:14px;bottom:14px;z-index:2147483600;',
      'font:600 14px/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;',
      'display:flex;flex-direction:column;align-items:flex-end;gap:8px;',
      'pointer-events:none;}',
      '#rx-host > *{pointer-events:auto;}',
      '.rx-btn{appearance:none;border:0;border-radius:999px;padding:13px 19px;',
      'background:#1f6feb;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.28);',
      'cursor:pointer;-webkit-tap-highlight-color:transparent;}',
      '.rx-btn:active{transform:translateY(1px);}',
      '.rx-btn.rx-alt{background:#4b5563;font-weight:500;padding:9px 14px;font-size:12px;}',
      '.rx-btn[disabled]{opacity:.6;cursor:default;}',
      '.rx-status{max-width:min(80vw,340px);background:#111827;color:#f9fafb;',
      'border-radius:12px;padding:10px 13px;font-weight:500;font-size:12.5px;',
      'line-height:1.45;box-shadow:0 4px 14px rgba(0,0,0,.28);white-space:pre-line;}',
      '.rx-status.rx-warn{background:#7c2d12;}',
      '.rx-status.rx-err{background:#7f1d1d;}',
      '.rx-status.rx-ok{background:#065f46;}',
      '.rx-panel{width:min(86vw,360px);background:#111827;color:#f9fafb;',
      'border-radius:14px;padding:14px;box-shadow:0 8px 28px rgba(0,0,0,.4);',
      'font-weight:500;font-size:12.5px;line-height:1.5;}',
      '.rx-panel h4{margin:0 0 8px;font-size:13px;font-weight:700;}',
      '.rx-panel p{margin:0 0 9px;color:#d1d5db;}',
      '.rx-panel input{width:100%;box-sizing:border-box;padding:9px 10px;',
      'border-radius:8px;border:1px solid #374151;background:#1f2937;',
      'color:#f9fafb;font:500 12.5px ui-monospace,SFMono-Regular,Menlo,monospace;}',
      '.rx-panel code{background:#1f2937;padding:1px 5px;border-radius:5px;',
      'font:500 11.5px ui-monospace,SFMono-Regular,Menlo,monospace;',
      'word-break:break-all;}',
      '.rx-row{display:flex;gap:7px;margin-top:9px;flex-wrap:wrap;}',
      '.rx-row .rx-btn{padding:9px 13px;font-size:12px;}',
      '.rx-note{color:#fbbf24;}',
      '.rx-link{color:#93c5fd;text-decoration:underline;word-break:break-all;}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  function say(msg, cls) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = 'rx-status' + (cls ? ' rx-' + cls : '');
    statusEl.style.display = msg ? 'block' : 'none';
  }

  // Stop our own events at our own controls, in the bubble phase, so nothing
  // reaches any document-level Crew Access handler. Registered before the
  // control's own handler, and stopPropagation does not affect other
  // listeners on the same element, so our buttons still work.
  // (Capture phase would be wrong here: a capture listener on the container
  // halts the event before it ever reaches the button inside it.)
  function isolate(el) {
    ['click', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown',
     'pointerup', 'keydown', 'keyup'].forEach(function (type) {
      el.addEventListener(type, function (e) { e.stopPropagation(); }, false);
    });
  }

  function button(label, cls, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'rx-btn' + (cls ? ' ' + cls : '');
    b.textContent = label;
    isolate(b);
    b.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      onClick(b);
    });
    return b;
  }

  function mount() {
    if (host && document.body.contains(host)) return;
    styleTag();
    host = document.createElement('div');
    host.id = 'rx-host';

    statusEl = document.createElement('div');
    statusEl.className = 'rx-status';
    statusEl.style.display = 'none';

    panelEl = document.createElement('div');
    panelEl.className = 'rx-panel';
    panelEl.style.display = 'none';
    isolate(panelEl);

    var exportBtn = button('Add to Calendar', '', runExport);
    host.appendChild(statusEl);
    host.appendChild(panelEl);
    var row = document.createElement('div');
    row.className = 'rx-row';
    row.style.justifyContent = 'flex-end';
    isolate(row);
    shareBtn = button('Share file\u2026', 'rx-alt', function (b) {
      if (!lastICS) { say('Tap Add to Calendar first.', 'warn'); return; }
      b.disabled = true;
      shareFile(lastICS.ics, lastICS.filename).then(function () {
        say('Shared ' + lastICS.filename + '.', 'ok');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') { say('Share cancelled.'); return; }
        say('Sharing is not available here \u2014 the file is already in your ' +
            'downloads.\n' + importHint(lastICS.filename), 'warn');
      }).then(function () { b.disabled = false; });
    });
    shareBtn.style.display = 'none';
    row.appendChild(shareBtn);
    if (ENABLE_API_DUMP) row.appendChild(button('Copy roster JSON', 'rx-alt', runApiDump));
    if (ENABLE_FEED) row.appendChild(button('Feed\u2026', 'rx-alt', toggleFeedPanel));
    host.appendChild(row);
    host.appendChild(exportBtn);
    document.body.appendChild(host);

    if (ENABLE_FEED) refreshFeedCfg().then(maybeAutoPublish);
  }

  function unmount() {
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null; statusEl = null; panelEl = null; shareBtn = null;
  }

  function hidePanel() { if (panelEl) panelEl.style.display = 'none'; }

  /* --------------------------------------------------------------- export */

  function isIOS() {
    var ua = navigator.userAgent || '';
    // iPadOS reports as Macintosh, so test for touch as well.
    return /iPad|iPhone|iPod/.test(ua) ||
           (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  }

  function makeBlob(ics) {
    return new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  }

  // Download is the dependable route on both platforms. On iOS the file lands
  // in Safari's download list, and opening it from there is what raises
  // Calendar's "Add All" sheet -- Calendar is not a share-sheet target for
  // .ics, which is why reaching for the share sheet first was wrong.
  function downloadFile(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.position = 'fixed';
    a.style.left = '-9999px';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 4000);
  }

  // Kept as an explicit, secondary choice: useful for sending the file
  // somewhere else (Files, Mail, another device), not for importing.
  function shareFile(ics, filename) {
    var blob = makeBlob(ics);
    if (!(navigator.canShare && window.File)) {
      return Promise.reject(new Error('unsupported'));
    }
    var file;
    try { file = new File([blob], filename, { type: 'text/calendar' }); }
    catch (e) { return Promise.reject(new Error('unsupported')); }
    if (!navigator.canShare({ files: [file] })) {
      return Promise.reject(new Error('unsupported'));
    }
    return navigator.share({ files: [file], title: CAL_NAME });
  }

  function importHint(filename) {
    if (isIOS()) {
      return 'Saved ' + filename + '.\nOpen Safari\u2019s downloads (the \u2193 ' +
             'arrow by the address bar), tap the file, then tap Add All.';
    }
    return 'Saved ' + filename + ' to Downloads.\nOpen it to import \u2014 ' +
           'Calendar will ask which calendar to add it to.';
  }

  /* ------------------------------------------------- calendar construction */

  var RJSON = window.RosterJSON;

  // The roster endpoint the page itself calls. A plain GET; it carries the
  // full nested structure (legs, layovers, hotels) that the rendered page
  // only paints once a trip is expanded.
  function fetchRoster() {
    return fetch(ROSTER_API, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (r) {
      if (!r.ok) throw new Error('roster endpoint returned HTTP ' + r.status);
      return r.json();
    });
  }

  function emptyError(msg) {
    var e = new Error(msg);
    e.empty = true;
    return e;
  }

  // mode 'file' -> include cancellation entries, since an import cannot
  //                remove events on its own.
  // mode 'feed' -> omit them: a subscription mirrors the feed, so anything
  //                absent simply disappears.
  function assemble(events, unknown, source, mode, base) {
    var ledger = loadLedger();
    var seq = ledger.seq + 1;
    var prev = ledgerIndex(ledger);
    var now = new Date().toISOString();
    var cancels = [];
    var changed = [], added = [];

    // Per-entry revisions. An entry whose content is identical to the last
    // export keeps its revision and its old LAST-MODIFIED, so a calendar that
    // honours iTIP sees nothing to do. Any change at all -- title, location,
    // times, all-day, free/busy -- bumps that entry's revision and stamps it
    // as modified now, which is what asks the calendar to update it.
    events.forEach(function (e) {
      var h = contentHash(e);
      var was = prev[e.uidKey];
      e._hash = h;
      if (!was) {
        e.sequence = 0;
        e.lastModified = now;
        added.push(e);
      } else if (was.hash !== h) {
        e.sequence = (typeof was.seq === 'number' ? was.seq : 0) + 1;
        e.lastModified = now;
        changed.push(e);
      } else {
        e.sequence = typeof was.seq === 'number' ? was.seq : 0;
        e.lastModified = was.lastModified || null;
      }
    });

    if (mode === 'file') {
      var live = {};
      events.forEach(function (e) { live[e.uidKey] = true; });
      cancels = ledger.events.filter(function (r) { return !live[r.uidKey]; })
        .map(function (r) {
          return {
            uidKey: r.uidKey,
            summary: r.summary || 'Removed from roster',
            location: '', description: 'No longer on roster',
            start: new Date(r.start), end: new Date(r.end),
            tz: r.tz || 'UTC', allDay: !!r.allDay,
            busy: 'FREE', kind: r.kind || 'cancelled', cancelled: true,
            // A withdrawal is itself a change, so it must out-rank whatever
            // revision the entry last carried.
            sequence: (typeof r.seq === 'number' ? r.seq : 0) + 1,
            lastModified: now
          };
        });
    }

    var ics = Core.buildICS(events.concat(cancels), {
      sequence: seq,
      uidScope: scopeId(),
      calendarName: CAL_NAME,
      displayTz: (base && Core.STATION_TZ[base]) || 'America/Los_Angeles',
      prodId: '-//Roster Exporter//Crew Access//EN'
    });

    return { ics: ics, events: events, cancels: cancels, unknown: unknown,
             source: source, base: base || '', seq: seq,
             added: added, changed: changed };
  }

  // The API is the source of record. The rendered page is the fallback, and
  // yields trip-level events only -- it simply does not contain the legs.
  function buildCalendar(mode) {
    return fetchRoster().then(function (payload) {
      var out = RJSON.buildEvents(payload, {});
      if (!out.events.length) throw emptyError('The roster endpoint returned no activities.');
      var base = (payload && payload.entity && payload.entity.activities || [])
        .map(function (a) { return a.base && a.base.id; })
        .filter(Boolean)[0] || '';
      return assemble(out.events, out.unknown, 'api', mode, base);
    }, function (netErr) {
      // Fall back to scraping the page.
      var acts = Core.extractRoster(document);
      if (!acts.length) {
        throw emptyError('Could not read the roster from the API (' +
          (netErr && netErr.message ? netErr.message : netErr) +
          ') and found nothing on the page either.');
      }
      var base = Core.inferBaseStation(acts);
      var events = Core.buildEvents(acts, { baseStation: base });
      var built = assemble(events, acts.filter(function (a) { return a.kind === 'unknown'; }),
                           'page', mode, base);
      built.fallbackReason = netErr && netErr.message ? netErr.message : String(netErr);
      return built;
    });
  }

  function commitLedger(built) {
    writeJSON(LEDGER_KEY, {
      seq: built.seq,
      events: built.events.map(minimalRecord),
      base: built.base
    });
  }

  function sourceNote(built) {
    if (built.source === 'api') return null;
    return 'Read from the page, not the API \u2014 trip-level only, no flights. ' +
           (built.fallbackReason ? '(' + built.fallbackReason + ')' : '');
  }

  function countsLine(built) {
    var k = {};
    built.events.forEach(function (e) { k[e.kind] = (k[e.kind] || 0) + 1; });
    // [singular, plural]; a count of one should read like one.
    var names = {
      trip: ['trip', 'trips'],
      leg: ['flight', 'flights'],
      layover: ['layover', 'layovers'],
      'forced-hotel': ['hotel', 'hotels'],
      'ground-task': ['ground duty', 'ground duties'],
      reserve: ['reserve day', 'reserve days'],
      off: ['day off', 'days off'],
      duty: ['duty', 'duties'],
      personal: ['personal activity', 'personal activities'],
      'trip-banner': ['trip banner', 'trip banners'],
      briefing: ['report', 'reports'],
      debriefing: ['debrief', 'debriefs'],
      unknown: ['unrecognised item', 'unrecognised items']
    };
    var order = ['trip', 'leg', 'layover', 'forced-hotel', 'ground-task',
                 'briefing', 'debriefing', 'reserve', 'duty', 'off', 'personal'];
    function word(key, n) {
      var pair = names[key];
      if (!pair) return key;
      return n === 1 ? pair[0] : pair[1];
    }
    var parts = [];
    order.forEach(function (key) {
      if (k[key]) { parts.push(k[key] + ' ' + word(key, k[key])); delete k[key]; }
    });
    Object.keys(k).forEach(function (key) {
      parts.push(k[key] + ' ' + word(key, k[key]));
    });
    return parts.join(', ');
  }

  /* --------------------------------------------------------- file export */

  function runExport(btn) {
    btn.disabled = true;
    say('Reading roster\u2026');
    buildCalendar('file').then(function (built) {
      commitLedger(built);

      var stamp = new Date().toISOString().slice(0, 10);
      var filename = 'crew-roster-' + stamp + '.ics';
      lastICS = { ics: built.ics, filename: filename };
      downloadFile(makeBlob(built.ics), filename);

      var lines = [];
      lines.push(built.events.length + ' events \u00b7 revision ' + built.seq);
      lines.push(countsLine(built));
      var unchanged = built.events.length - built.added.length - built.changed.length;
      lines.push(built.added.length + ' new \u00b7 ' + built.changed.length +
                 ' changed \u00b7 ' + unchanged + ' unchanged');
      var note = sourceNote(built);
      if (note) lines.push(note);
      if (built.cancels.length) {
        lines.push(built.cancels.length + ' removed from roster \u2014 check they disappeared.');
      }
      if (built.unknown.length) lines.push(built.unknown.length + ' activity type(s) not recognised.');
      lines.push(importHint(filename));
      say(lines.join('\n'), (built.unknown.length || note) ? 'warn' : null);
      if (shareBtn) shareBtn.style.display = 'inline-block';
    }).catch(function (err) {
      if (err && err.empty) {
        say(err.message + '\nOpen the Roster view and try again.', 'warn');
      } else {
        say('Export failed: ' + (err && err.message ? err.message : String(err)), 'err');
        if (window.console) console.error('[RosterExporter]', err);
      }
    }).then(function () { btn.disabled = false; });
  }

  /* ------------------------------------------------------- feed publishing */

  function publishNow(opts) {
    opts = opts || {};
    return buildCalendar('feed').then(function (built) {
      return Feed.publish(built.ics, { force: opts.force }).then(function (res) {
        commitLedger(built);
        return { res: res, built: built };
      });
    });
  }

  function maybeAutoPublish() {
    if (!ENABLE_FEED) return;
    if (autoPublishDone) return;
    if (!feedCfg || !feedCfg.connected) return;
    autoPublishDone = true;
    say('Updating calendar feed\u2026');
    publishNow({}).then(function (out) {
      var b = out.built, r = out.res;
      var lines = [];
      lines.push((r.changed ? 'Feed updated' : 'Feed already current') +
                 ' \u00b7 ' + b.events.length + ' events \u00b7 revision ' + b.seq);
      lines.push(countsLine(b));
      var note = sourceNote(b);
      if (note) lines.push(note);
      if (r.changed) lines.push('Your subscribed calendar will pick this up on its next refresh.');
      if (b.unknown.length) lines.push(b.unknown.length + ' activity type(s) not recognised.');
      say(lines.join('\n'), (b.unknown.length || note) ? 'warn' : 'ok');
    }).catch(function (err) {
      if (err && err.empty) { say(''); autoPublishDone = false; return; }
      say('Feed update failed: ' + (err && err.message ? err.message : err) +
          '\nTap Add to Calendar for a one-off file.', 'err');
    });
  }

  /* ------------------------------------------------------------ feed panel */

  function toggleFeedPanel() {
    if (!panelEl) return;
    if (panelEl.style.display !== 'none') { hidePanel(); return; }
    refreshFeedCfg().then(renderFeedPanel);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Describe a token failure usefully, including the token's shape, never
  // its value.
  function describeTokenFailure(err, token) {
    var msg = (err && err.message) ? err.message : String(err);
    var lines = [msg];
    var kind = /^github_pat_/.test(token) ? 'fine-grained (github_pat_)'
             : /^ghp_/.test(token) ? 'classic (ghp_)'
             : /^gho_|^ghu_|^ghs_/.test(token) ? 'an app token'
             : 'unrecognised prefix';
    lines.push('Token looks like: ' + kind + ', ' + token.length + ' characters.');
    if (/^github_pat_/.test(token)) {
      lines.push('Fine-grained tokens cannot create gists. Create a classic ' +
                 'token instead \u2014 the link above pre-ticks the gist scope.');
    } else if (/^ghp_/.test(token) && token.length < 40) {
      lines.push('That is shorter than a classic token usually is, so it may ' +
                 'have been copied incompletely.');
    }
    return lines.join('\n');
  }

  // Token field + save action, shared by first-time setup and token renewal.
  function tokenEntry(saveLabel, onSaved) {
    var wrap = el('div');

    var link = el('a', 'rx-link', 'github.com/settings/tokens/new?scopes=gist');
    link.href = 'https://github.com/settings/tokens/new?scopes=gist&description=crew-roster-feed';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    isolate(link);
    wrap.appendChild(link);

    var input = document.createElement('input');
    input.type = 'password';
    input.placeholder = 'ghp_\u2026';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.style.marginTop = '9px';
    isolate(input);
    wrap.appendChild(input);

    var row = el('div', 'rx-row');
    row.appendChild(button(saveLabel, '', function (b) {
      var token = input.value.trim();
      if (!token) { say('Paste a token first.', 'warn'); return; }
      b.disabled = true;
      say('Checking the token with GitHub\u2026');
      Feed.saveToken(token)
        .then(refreshFeedCfg)
        .then(function () { return publishNow({ force: true }); })
        .then(function (out) {
          input.value = '';
          showTokenEntry = false;
          return refreshFeedCfg().then(function () { onSaved(out); });
        })
        .catch(function (err) {
          say(describeTokenFailure(err, token), 'err');
          b.disabled = false;
        });
    }));
    row.appendChild(button('Test token', 'rx-alt', function (b) {
      var token = input.value.trim();
      if (!token) { say('Paste a token first.', 'warn'); return; }
      b.disabled = true;
      say('Asking GitHub who this token belongs to\u2026');
      Feed.testToken(token).then(function (r) {
        var w = r.via || {};
        say('Token works \u00b7 account ' + (r.login || '?') + '\n' +
            'Delivered via ' + (w.via || '?') + ' using ' + (w.scheme || '?') + '.\n' +
            'Now tap ' + saveLabel + '.', 'ok');
      }).catch(function (err) {
        say(describeTokenFailure(err, token), 'err');
      }).then(function () { b.disabled = false; });
    }));
    row.appendChild(button('Cancel', 'rx-alt', function () {
      showTokenEntry = false;
      if (feedCfg && feedCfg.connected) renderFeedPanel(); else hidePanel();
    }));
    wrap.appendChild(row);
    return wrap;
  }

  function renderFeedPanel() {
    if (!panelEl) return;
    while (panelEl.firstChild) panelEl.removeChild(panelEl.firstChild);
    panelEl.style.display = 'block';

    if (feedCfg && feedCfg.connected) {
      panelEl.appendChild(el('h4', null, 'Calendar feed connected'));
      panelEl.appendChild(el('p', null,
        'Your roster republishes automatically whenever you open this page. ' +
        'Subscribe once on each device:'));
      var url = el('code', null, feedCfg.url);
      panelEl.appendChild(url);

      var row1 = el('div', 'rx-row');
      row1.appendChild(button('Subscribe on this device', '', function () {
        window.location.href = feedCfg.url.replace(/^https:/, 'webcal:');
      }));
      panelEl.appendChild(row1);

      var row2 = el('div', 'rx-row');
      row2.appendChild(button('Copy feed URL', 'rx-alt', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(feedCfg.url)
            .then(function () { say('Feed URL copied.', 'ok'); },
                  function () { say('Could not copy \u2014 select the URL above.', 'warn'); });
        } else {
          say('Clipboard unavailable \u2014 select the URL above.', 'warn');
        }
      }));
      row2.appendChild(button('Publish now', 'rx-alt', function (b) {
        b.disabled = true;
        say('Publishing\u2026');
        publishNow({ force: true }).then(function (out) {
          say('Feed published \u00b7 ' + out.built.events.length + ' events \u00b7 revision ' +
              out.built.seq, 'ok');
        }).catch(function (err) {
          say('Publish failed: ' + (err && err.message ? err.message : err), 'err');
        }).then(function () { b.disabled = false; });
      }));
      row2.appendChild(button('Replace token', 'rx-alt', function () {
        showTokenEntry = true;
        renderFeedPanel();
      }));
      row2.appendChild(button('Disconnect', 'rx-alt', function () {
        Feed.disconnect().then(function () {
          autoPublishDone = false;
          return refreshFeedCfg();
        }).then(function () {
          say('Feed disconnected. The gist itself still exists \u2014 delete it on GitHub if you want it gone.', 'warn');
          renderFeedPanel();
        });
      }));
      panelEl.appendChild(row2);

      if (showTokenEntry) {
        panelEl.appendChild(el('p', null,
          'Paste a new token. Your existing gist and feed URL are kept, so ' +
          'there is no need to re-subscribe on any device.'));
        panelEl.appendChild(tokenEntry('Save token', function (out) {
          say('Token replaced \u00b7 feed republished with ' +
              out.built.events.length + ' events.', 'ok');
          renderFeedPanel();
        }));
      }

      if (Feed.tokenStorageIsPageReadable) {
        panelEl.appendChild(el('p', 'rx-note',
          'Note: this browser has no extension storage available, so the token ' +
          'is held in localStorage, which page scripts can read. Use a ' +
          'gist-only token with an expiry.'));
      }
      return;
    }

    panelEl.appendChild(el('h4', null, 'Set up the calendar feed'));
    panelEl.appendChild(el('p', null,
      'Publishes your roster to a secret GitHub gist so Calendar can subscribe ' +
      'to it. Removals then disappear on their own, and there is nothing to tap ' +
      'again.'));
    panelEl.appendChild(el('p', null,
      'Gists need a classic token \u2014 fine-grained tokens have no Gists ' +
      'permission. This link pre-ticks the one scope required (gist) and ' +
      'nothing else:'));
    panelEl.appendChild(tokenEntry('Connect & publish', function (out) {
      say('Feed created \u00b7 ' + out.built.events.length +
          ' events. Now tap Subscribe on this device.', 'ok');
      renderFeedPanel();
    }));
    panelEl.appendChild(el('p', 'rx-note',
      'A secret gist is unlisted but not private: anyone who learns the URL ' +
      'can read your schedule.'));
  }

  /* --------------------------------------------- diagnostics (read-only GET) */

  function runApiDump(btn) {
    btn.disabled = true;
    say('Fetching roster JSON…');
    fetch(ROSTER_API, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (text) {
      return (navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard')))
        .then(function () {
          say('Roster JSON copied (' + text.length.toLocaleString() + ' chars).');
        }, function () {
          var blob = new Blob([text], { type: 'application/json' });
          downloadFile(blob, 'roster-api.json');
          say('Clipboard unavailable — saved roster-api.json instead.');
        });
    }).catch(function (err) {
      say('Could not read roster JSON: ' + (err && err.message ? err.message : err), 'err');
    }).then(function () { btn.disabled = false; });
  }

  /* ------------------------------------------------------ route observation */

  function onRoster() {
    if (!document.body) return false;
    if (!document.querySelector('[data-cy="activities-container"]') &&
        !document.querySelector('[data-cy="activity"]')) return false;
    return true;
  }

  var tick = null;
  function evaluate() {
    if (tick) return;
    tick = setTimeout(function () {
      tick = null;
      if (onRoster()) mount(); else unmount();
    }, 300);
  }

  function start() {
    evaluate();
    var mo = new MutationObserver(evaluate);
    mo.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('popstate', evaluate);
    window.addEventListener('hashchange', evaluate);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
