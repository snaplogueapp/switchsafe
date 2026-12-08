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
       hasBom: bool
     }
     spans are offsets into the ORIGINAL text (BOM included), covering
     the raw field token, quotes included when present. */
  function parseCSV(text) {
    if (typeof text !== 'string') throw new Error('CSV input must be text.');
    var records = [];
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
        if (text[i] === '"') {
          // Quoted field.
          i++; // opening quote
          while (i < n) {
            var c = text[i];
            if (c === '"') {
              if (text[i + 1] === '"') { value += '"'; i += 2; }
              else { i++; break; } // closing quote
            } else { value += c; i++; }
          }
          // Tolerate stray characters between closing quote and delimiter.
          while (i < n && text[i] !== ',' && text[i] !== '\r' && text[i] !== '\n') i++;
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
    return { records: records, hasBom: hasBom };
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
