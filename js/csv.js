/* ============================================================
   SwitchSafe — csv.js
   A small, careful CSV reader/writer (RFC 4180 style).
   Zero dependencies. Runs in the browser and in Node (tests).

   The reader tracks the exact character span of every field in
   the original text. That is what lets the kit rewrite single
   cells in a seller's Shopify export while leaving every other
   byte of their file exactly as they gave it to us.
   ============================================================ */
(function (root) {
  'use strict';

  var SS = root.SS = root.SS || {};

  /* Parse CSV text.
     Returns {
       records: [ { cells: [string...], spans: [{start,end}...] } ],
       hasBom: bool,
       warnings: [ { kind, record, field } ... ]
     }
     spans are offsets into the ORIGINAL text (BOM included), covering
     the raw field token, quotes included when present.

     The parser stays tolerant of damaged quoting — stray characters
     after a closing quote are skipped, an unterminated quote swallows
     the tail of the file — because refusing a seller's whole export
     over one bent row would be worse. But tolerance used to be
     SILENT: the dropped bytes vanished and the surviving cells were
     presented as the file's truth (round-6 marathon R6-4). Every act
     of tolerance now leaves a warning behind — kind
     'stray-after-quote' or 'unterminated-quote', with the 0-based
     record and field it happened in — and the checker surfaces the
     damaged-row count in its notes. */
  function parseCSV(text) {
    if (typeof text !== 'string') throw new Error('CSV input must be text.');
    var records = [];
    var warnings = [];
    var i = 0;
    var n = text.length;
    var hasBom = false;
    if (n > 0 && text.charCodeAt(0) === 0xFEFF) { hasBom = true; i = 1; }

    while (i < n) {
      // Skip a single trailing empty line at end of file.
      if (text[i] === '\r' || text[i] === '\n') {
        // A blank line between records: skip it, it carries no data.
        if (text[i] === '\r' && text[i + 1] === '\n') i += 2; else i += 1;
        if (i >= n) break;
        if (text[i] === '\r' || text[i] === '\n') continue;
      }
      var cells = [];
      var spans = [];
      var recordDone = false;
      while (!recordDone) {
        var fieldStart = i;
        var value = '';
        /* A quote that opens after leading spaces still opens a
           quoted field. Spreadsheet tools write rows like
           ' "Mug, blue",10.00,…' when a column is nudged, and
           Excel and Sheets both read the field as quoted — but
           this reader used to recognise a quote only as the very
           first character, so the field fell through to the plain
           branch and split at the embedded comma: the title
           became '"Mug', the quantity became the SKU, and
           nothing anywhere said a word (round-12 marathon
           R12-5). Leading spaces or tabs before an opening quote
           are now stepped over; the span still starts at the
           field's true first character, so a splice replaces the
           whole raw token, spaces included. A field of spaces
           with no quote after them is read as before. */
        var look = i;
        while (text[look] === ' ' || text[look] === '\t') look++;
        if (text[i] === '"' || (look > i && text[look] === '"')) {
          if (text[i] !== '"') i = look;
          // Quoted field.
          i++; // opening quote
          var closed = false;
          while (i < n) {
            var c = text[i];
            if (c === '"') {
              if (text[i + 1] === '"') { value += '"'; i += 2; }
              else { i++; closed = true; break; } // closing quote
            } else { value += c; i++; }
          }
          if (!closed) {
            // The quote never closed: everything left in the file
            // was swallowed into this one field. Tolerated, but
            // never silently (R6-4).
            warnings.push({ kind: 'unterminated-quote', record: records.length, field: cells.length });
          }
          // Tolerate stray characters between closing quote and delimiter.
          var skippedStray = false;
          while (i < n && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') { i++; skippedStray = true; }
          if (closed && skippedStray) {
            // Bytes the file carried were dropped to keep parsing.
            // Tolerated, but never silently (R6-4).
            warnings.push({ kind: 'stray-after-quote', record: records.length, field: cells.length });
          }
        } else {
          while (i < n && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') {
            value += text[i]; i++;
          }
        }
        cells.push(value);
        spans.push({ start: fieldStart, end: i });
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '\r' && text[i + 1] === '\n') { i += 2; recordDone = true; }
        else if (text[i] === '\r' || text[i] === '\n') { i += 1; recordDone = true; }
        else { recordDone = true; } // EOF
      }
      records.push({ cells: cells, spans: spans });
    }
    return { records: records, hasBom: hasBom, warnings: warnings };
  }

  /* Quote one field for output, only when it needs it. */
  function quoteField(value) {
    var s = value == null ? '' : String(value);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /* Serialise an array of row arrays to CSV text (CRLF line endings,
     the dialect both Etsy and Shopify emit and accept). */
  function toCSV(rows) {
    return rows.map(function (row) {
      return row.map(quoteField).join(',');
    }).join('\r\n') + '\r\n';
  }

  /* Replace the raw field token at `span` in `text` with a new value,
     quoting only if the new value requires it. Used for surgical,
     byte-preserving edits of the seller's own file. */
  function spliceField(text, span, newValue) {
    return text.slice(0, span.start) + quoteField(newValue) + text.slice(span.end);
  }

  SS.csv = {
    parse: parseCSV,
    toCSV: toCSV,
    quoteField: quoteField,
    spliceField: spliceField
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SS.csv;
})(typeof window !== 'undefined' ? window : globalThis);
