/* ============================================================
   SwitchSafe — schemas.js
   Turns the two real export files into structures the checker
   can reason about. Column names verified against the platforms'
   own documentation (Dec 2026):

   ETSY — "Download Data" listings file (EtsyListingsDownload.csv),
   Shop Manager → Settings → Options → Download Data:
   TITLE, DESCRIPTION, PRICE, CURRENCY_CODE, QUANTITY, TAGS,
   MATERIALS, IMAGE1…IMAGE10, SECTION_TITLE,
   VARIATION 1 TYPE / NAME / VALUES, VARIATION 2 TYPE / NAME / VALUES,
   SKU. One row per listing; QUANTITY is the listing's total;
   the SKU cell carries every variation's SKU, comma-joined
   (Shopify's own Etsy guide shows "TS123-S,TS123-M,TS123-L").

   SHOPIFY — product export CSV, classic and current headings both
   accepted (Handle | URL handle, Variant SKU | SKU,
   Variant Inventory Qty | Inventory quantity, Variant Price | Price,
   Option1 Name | Option1 name, …). One row per variant, grouped by
   handle. Stores with several locations get NO quantity column in
   the product export — we detect that and say so, never guess.
   ============================================================ */
(function (root) {
  'use strict';

  var SS = root.SS = root.SS || {};
  var csv = SS.csv;
  if (!csv && typeof require !== 'undefined') { csv = require('./csv.js'); }

  /* Invisible format characters — zero-width spaces and joiners,
     byte-order marks, left/right marks, the bidi embedding and
     override controls, the word joiner. Tools and copy-paste can
     smuggle them inside a SKU, where they are invisible in every
     editor: "ABC\u200B123" prints exactly like "ABC123" but is a
     different string, so the two sides never matched and the
     issue text showed the seller two SKUs that looked identical,
     with no hint why (round-6 marathon R6-3). They carry no
     meaning in an identifier, so they are stripped before any
     comparison — in norm() below, and in the checker's raw-text
     comparison via the exported stripInvisibles. The set was
     audited against the whole Unicode Cf (format) category in
     round 12 (R12-4): the soft hyphen U+00AD — the one that
     round caught manufacturing a mismatch — the Arabic letter
     mark U+061C, the Mongolian vowel separator U+180E, the
     invisible operators U+2061–U+2064 and the bidi isolates
     U+2066–U+206F joined the original list. */
  var INVISIBLE_FORMAT = /[\u00AD\u061C\u180E\u200B\u200C\u200D\uFEFF\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F]/g;
  function stripInvisibles(s) {
    return String(s == null ? '' : s).replace(INVISIBLE_FORMAT, '');
  }

  /* The comparison form for SKUs, headers and option values:
     case and spaces — leading, trailing or between the letters —
     never make two of these different things. "MY SKU 1" and
     "MYSKU1" are the same SKU typed two ways, and the checker
     promises to catch exactly that. Anything beyond case/spaces
     (a hyphen, a digit, a letter) still separates two SKUs.
     Unicode form never separates them either: the same text
     written precomposed (é as one code point) or decomposed
     (e + a combining accent) by two different tools is the same
     SKU, so the text is NFC-normalised before anything else is
     done to it (round-5 marathon R5-3). Invisible format
     characters never separate them either (R6-3, above). */
  function norm(s) {
    return stripInvisibles(s).normalize('NFC').trim().toLowerCase().normalize('NFC').replace(/\s+/g, '');
  }

  /* Find a column index by trying synonyms, case-insensitively. */
  function findCol(headers, synonyms) {
    var lowered = headers.map(function (h) { return norm(h); });
    for (var k = 0; k < synonyms.length; k++) {
      var idx = lowered.indexOf(norm(synonyms[k]));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  /* Duplicate column headers (round-8 marathon R8-2). A file
     whose header row names the same recognised column twice —
     "SKU" and "SKU" again, the classic spreadsheet accident of
     pasting an export beside another export — used to resolve
     in silence: findCol takes the first, and whatever the
     second column held (a whole second set of SKUs, a second
     set of titles) vanished without a word anywhere. The first
     column still wins — changing which one is read would be a
     guess, not a fix — but the duplication is now reported:
     one warning per duplicated column, naming it as the file
     itself names it, and the checker repeats it in its notes
     so the seller can decide which column was the real one. */
  function duplicateHeaderWarnings(headers, groups) {
    var lowered = headers.map(function (h) { return norm(h); });
    var recognised = {};
    groups.forEach(function (g) {
      g.forEach(function (s) { recognised[norm(s)] = 1; });
    });
    var seen = {}, warned = {}, out = [];
    lowered.forEach(function (n, i) {
      if (!recognised[n]) return;
      if (seen[n] && !warned[n]) {
        warned[n] = 1;
        out.push({ kind: 'duplicate-header', column: String(headers[i] == null ? '' : headers[i]).trim() });
      }
      seen[n] = 1;
    });
    return out;
  }

  function cellAt(record, idx) {
    if (idx < 0 || !record) return '';
    var v = record.cells[idx];
    return v == null ? '' : String(v);
  }

  /* A spreadsheet accident seen in the wild (round-4 marathon
     R4-1): the file's own header row pasted again mid-file as a
     data row. It is not a listing or a product — without a guard
     it was inventoried as a phantom ("TITLE" carrying SKU "SKU")
     and given a verdict and issues of its own. Both parsers skip
     such a row wherever it appears. The comparison is against
     THIS file's header row, cell for cell in order, with the same
     trimming the parsers apply to every value they read; a row
     that merely resembles the header — any one cell different —
     is real (if odd) data and stays. */
  function isRepeatedHeader(rec, headers) {
    if (!rec || !rec.cells || !headers) return false;
    var n = Math.max(rec.cells.length, headers.length);
    for (var i = 0; i < n; i++) {
      var a = i < rec.cells.length ? String(rec.cells[i] == null ? '' : rec.cells[i]).trim() : '';
      var b = i < headers.length ? String(headers[i] == null ? '' : headers[i]).trim() : '';
      if (a !== b) return false;
    }
    return true;
  }

  /* Real exports write numbers the way humans do: "$12.50",
     "£12.50", "1,000", "1 000", "1 299.99". Strip the currency
     symbols ($ £ €) and the thousands separators (commas AND
     spaces) before parsing, on BOTH the quantity and the price
     path. A currency-prefixed price used to parse to null and
     silently vanish — a real price difference was missed — and
     a thousands-separated quantity used to parse as its first
     group ("1,000" → 1), manufacturing a stock problem that
     wasn't there (round-3 marathon R3-1). Whatever survives the
     stripping must still be a plain number: empty or garbage
     text parses to null and the comparison is honestly skipped,
     exactly as before; negatives keep working. */
  function cleanNumberText(s) {
    if (s == null) return null;
    var t = String(s).trim().replace(/[$£€]/g, '').replace(/[,\s]+/g, '');
    return t === '' ? null : t;
  }

  /* A quantity must be a whole number, read whole. parseInt
     alone truncates at the first character it dislikes —
     "1e3" became 1, "7abc" became 7, "5.9" became 5 — and a
     truncated count is worse than no count: set against the
     other side's real figure it manufactures a stock agreement
     (or a stock problem) out of a number nobody wrote
     (round-11 marathon R11-1). So the cleaned text must be a
     plain integer and nothing else, with one honest exception:
     a trailing ".0" form ("5.0", "5.00") is how spreadsheet
     tools write a whole number, and reads as that integer.
     Anything else — a decimal fraction, an exponent, trailing
     letters — is not a count we can read, and parses to null
     so the comparison is honestly skipped (and, since round
     11, honestly reported — see the checker). The price path
     below keeps its parseFloat behaviour: "1e3" IS 1000 as a
     price, and a price of 5.9 is a real price. */
  function parseIntOrNull(s) {
    var t = cleanNumberText(s);
    if (t == null) return null;
    if (!/^[+-]?\d+(\.0+)?$/.test(t)) return null;
    var v = parseInt(t, 10);
    return isNaN(v) ? null : v;
  }

  function parsePriceOrNull(s) {
    var t = cleanNumberText(s);
    if (t == null) return null;
    var v = parseFloat(t);
    return isNaN(v) ? null : v;
  }

  function splitList(cellValue) {
    if (!cellValue) return [];
    return String(cellValue).split(',').map(function (x) { return x.trim(); })
      .filter(function (x) { return x !== ''; });
  }

  /* ---------------- file identity ----------------
     Each slot verifies the file really is that platform's export
     before a single row is read. A Shopify file carries a Handle /
     URL handle column and never an Etsy-only column; an Etsy
     listings download always carries at least one Etsy-only
     column (CURRENCY_CODE, a VARIATION column, SECTION_TITLE).
     Without this, a current-generation Shopify export (plain
     Title / SKU headings) parses as "Etsy listings" — and the
     same file in both slots manufactured a false all-clear. */

  var ETSY_ONLY_COLS = ['CURRENCY_CODE', 'CURRENCY CODE',
    'VARIATION 1 NAME', 'VARIATION 1 VALUES',
    'VARIATION 2 NAME', 'VARIATION 2 VALUES', 'SECTION_TITLE'];

  function hasAnyCol(headers, synonyms) { return findCol(headers, synonyms) !== -1; }

  /* ---------------- Etsy ---------------- */

  function parseEtsy(text) {
    var parsed = csv.parse(text);
    if (!parsed.records.length) throw new Error('That file is empty.');
    var headers = parsed.records[0].cells;
    if (hasAnyCol(headers, ['Handle', 'URL handle'])) {
      throw new Error('That looks like a Shopify products file, not the Etsy listings file. ' +
        'This slot needs your Etsy export — in Etsy: Shop Manager → Settings → Options → ' +
        'Download Data → “Currently for sale listings”.');
    }
    if (!hasAnyCol(headers, ETSY_ONLY_COLS)) {
      throw new Error('That doesn’t look like the Etsy listings file — it’s missing the columns ' +
        'Etsy puts in that download (like CURRENCY_CODE). In Etsy: Shop Manager → Settings → ' +
        'Options → Download Data → “Currently for sale listings”.');
    }
    var col = {
      title: findCol(headers, ['TITLE']),
      price: findCol(headers, ['PRICE']),
      currency: findCol(headers, ['CURRENCY_CODE', 'CURRENCY CODE']),
      quantity: findCol(headers, ['QUANTITY']),
      sku: findCol(headers, ['SKU']),
      var1Name: findCol(headers, ['VARIATION 1 NAME']),
      var1Values: findCol(headers, ['VARIATION 1 VALUES']),
      var2Name: findCol(headers, ['VARIATION 2 NAME']),
      var2Values: findCol(headers, ['VARIATION 2 VALUES'])
    };
    if (col.title === -1 || col.sku === -1) {
      throw new Error('No TITLE or SKU column — is this the Etsy listings file? ' +
        'In Etsy: Shop Manager → Settings → Options → Download Data → “Currently for sale listings”.');
    }
    var listings = [];
    var uncheckableRows = 0;
    var repeatedHeaderRows = 0;
    var wrongShapeRows = 0;
    var acceptedRows = 0;
    for (var r = 1; r < parsed.records.length; r++) {
      var rec = parsed.records[r];
      if (isRepeatedHeader(rec, headers)) { repeatedHeaderRows++; continue; } // header pasted mid-file — not a listing, but counted (R12-2)
      /* Row-shape validation (round-12 marathon R12-1). The
         identity checks above read the HEADER row only, so a
         file carrying an Etsy header over Shopify-shaped data
         rows sailed through: every row became a "listing" whose
         title was a Shopify handle and whose SKU was the Variant
         Grams cell ("200"). A row wider than this file's own
         header cannot belong to this file's shape — a real Etsy
         row never carries more cells than the header names — so
         it is counted here, never turned into a listing, and
         named in the checker's notes; if such rows predominate,
         the file is refused by name below. */
      if (rec.cells.length > headers.length) { wrongShapeRows++; continue; }
      var rowBlank = rec.cells.every(function (c) {
        return String(c == null ? '' : c).trim() === '';
      });
      if (rowBlank) continue; // a blank line is no shape at all
      acceptedRows++;
      var title = cellAt(rec, col.title).trim();
      if (title === '' && cellAt(rec, col.sku).trim() === '') {
        /* No title and no SKU — the row has no identity the
           checker can match or display by. A row whose every
           cell is blank is a blank line and is skipped in
           silence, as blank lines should be. But a row carrying
           real data anywhere else — a description, a price, a
           quantity — is a listing the seller put there, and
           dropping it quietly manufactured an all-clear that
           never mentioned it (round-8 marathon R8-1). It cannot
           stand among the listings (no name, no SKU, nothing
           for the kit to fix by), so it is counted here and the
           checker names the count in its notes. */
        var hasData = rec.cells.some(function (c) {
          return String(c == null ? '' : c).trim() !== '';
        });
        if (hasData) uncheckableRows++;
        continue;
      }
      var skuCell = cellAt(rec, col.sku);
      var skus = splitList(skuCell);
      var values1 = splitList(cellAt(rec, col.var1Values));
      var values2 = splitList(cellAt(rec, col.var2Values));
      var allValues = values1.concat(values2);
      listings.push({
        index: listings.length,
        recordIndex: r,
        title: title,
        price: parsePriceOrNull(cellAt(rec, col.price)),
        priceRaw: cellAt(rec, col.price).trim(),
        currency: cellAt(rec, col.currency).trim(),
        quantity: parseIntOrNull(cellAt(rec, col.quantity)),
        skuCell: skuCell,
        skus: skus,
        skuNorms: skus.map(norm),
        hasVariations: values1.length > 0 || values2.length > 0,
        variationNames: [cellAt(rec, col.var1Name).trim(), cellAt(rec, col.var2Name).trim()]
          .filter(function (x) { return x !== ''; }),
        variationValues: allValues,
        variationValueNorms: allValues.map(norm)
      });
    }
    if (wrongShapeRows > 0 && wrongShapeRows >= acceptedRows) {
      // The rows predominantly fit the OTHER platform's shape
      // (R12-1): verdicts over them would be manufactured, so
      // the file is refused by name rather than half-read.
      throw new Error('That doesn’t look like the Etsy listings file — its rows are wider than ' +
        'its own header and look like rows from a Shopify products export. The two exports are ' +
        'different shapes; this slot needs the Etsy one — in Etsy: Shop Manager → Settings → ' +
        'Options → Download Data → “Currently for sale listings”.');
    }
    if (!listings.length) {
      throw new Error('That Etsy file has no listings in it — the check needs one row per listing. ' +
        'If your shop does have listings, check you picked the “Currently for sale listings” download.');
    }
    /* Which comparison columns the file actually carries. TITLE
       and SKU are identity — missing means refusal, above. But
       QUANTITY, PRICE and CURRENCY_CODE feed comparisons, and a
       renamed one used to fail silently: every value parsed to
       null, the comparison vanished, and a listing could walk
       away "Safe" on a check that never ran (round-5 marathon
       R5-2). The parser reports what it found; the checker
       refuses to stay quiet about the rest. */
    return {
      listings: listings, headers: headers, source: parsed,
      hasQuantityColumn: col.quantity !== -1,
      hasPriceColumn: col.price !== -1,
      hasCurrencyColumn: col.currency !== -1,
      // Rows that carry data but no title and no SKU (R8-1,
      // above) — counted, never silently dropped; the checker
      // names the count in its notes.
      uncheckableRows: uncheckableRows,
      // Header rows repeated mid-file (round-12 marathon
      // R12-2) — skipped as before, but counted so the checker
      // can name them instead of swallowing them in silence.
      repeatedHeaderRows: repeatedHeaderRows,
      // Rows wider than this file's own header (round-12
      // marathon R12-1) — never turned into listings; counted
      // so the checker can name them.
      wrongShapeRows: wrongShapeRows,
      // Recognised columns the header row names more than once
      // (round-8 marathon R8-2) — the first was used; the
      // checker names the duplication in its notes.
      headerWarnings: duplicateHeaderWarnings(headers, [
        ['TITLE'], ['PRICE'], ['CURRENCY_CODE', 'CURRENCY CODE'], ['QUANTITY'], ['SKU'],
        ['VARIATION 1 NAME'], ['VARIATION 1 VALUES'],
        ['VARIATION 2 NAME'], ['VARIATION 2 VALUES']
      ]),
      // Rows the CSV reader had to tolerate damaged quoting in
      // (round-6 marathon R6-4) — the checker names them in its
      // notes rather than presenting bent cells as the truth.
      parseWarnings: parsed.warnings || []
    };
  }

  /* ---------------- Shopify ---------------- */

  var SHOPIFY_COLS = {
    handle: ['Handle', 'URL handle'],
    title: ['Title'],
    sku: ['Variant SKU', 'SKU'],
    qty: ['Variant Inventory Qty', 'Inventory quantity'],
    price: ['Variant Price', 'Price'],
    opt1Name: ['Option1 Name', 'Option1 name'],
    opt1Value: ['Option1 Value', 'Option1 value'],
    opt2Name: ['Option2 Name', 'Option2 name'],
    opt2Value: ['Option2 Value', 'Option2 value'],
    opt3Name: ['Option3 Name', 'Option3 name'],
    opt3Value: ['Option3 Value', 'Option3 value']
  };

  function parseShopify(text) {
    var parsed = csv.parse(text);
    if (!parsed.records.length) throw new Error('That file is empty.');
    var headers = parsed.records[0].cells;
    var col = {};
    Object.keys(SHOPIFY_COLS).forEach(function (k) { col[k] = findCol(headers, SHOPIFY_COLS[k]); });
    if (col.handle === -1 && hasAnyCol(headers, ETSY_ONLY_COLS)) {
      throw new Error('That looks like an Etsy listings file, not the Shopify products export. ' +
        'This slot needs your Shopify export — in Shopify: Products → Export → “All products”.');
    }
    if (col.handle === -1 || col.sku === -1) {
      throw new Error('No Handle or Variant SKU column — is this the Shopify products export? ' +
        'In Shopify: Products → Export → “All products”.');
    }
    var hasQtyColumn = col.qty !== -1;
    // A standard Shopify export carries no currency column; some
    // market/international exports do. If the file names its own
    // currency we keep it — prices are never labelled with the
    // Etsy file's currency instead.
    var currencyCol = findCol(headers, ['Currency', 'Variant Currency', 'Shop Currency']);
    var currency = '';
    if (currencyCol !== -1) {
      for (var cr = 1; cr < parsed.records.length; cr++) {
        if (isRepeatedHeader(parsed.records[cr], headers)) continue; // not a data row
        var cv = cellAt(parsed.records[cr], currencyCol).trim();
        if (cv !== '') { currency = cv; break; }
      }
    }
    var products = [];
    var byHandle = {};
    var skuIndex = {}; // norm -> [ {product, variant} ]
    var uncheckableRows = 0;
    var repeatedHeaderRows = 0;
    var wrongShapeRows = 0;
    var acceptedRows = 0;

    for (var r = 1; r < parsed.records.length; r++) {
      var rec = parsed.records[r];
      if (isRepeatedHeader(rec, headers)) { repeatedHeaderRows++; continue; } // header pasted mid-file — not a product, but counted (R12-2)
      /* Row-shape validation (round-12 marathon R12-1), the
         mirror of the Etsy side. The identity checks above read
         the HEADER row only, so a Shopify header over
         Etsy-shaped data rows sailed through: every row became
         a hollow "product" whose handle was an Etsy title. Two
         shapes give such a row away: it is wider than this
         file's own header, or its Handle cell is no handle at
         all — a Shopify handle is one unbroken slug, never a
         phrase with spaces or commas like an Etsy title. (One
         odd capitalised word still passes: the R4-1 near-miss
         row "Handles,…" is a real, if strange, product row,
         and only a title-shaped cell gives a row away.) Such
         rows are counted here, never turned into products, and
         named in the checker's notes; if they predominate, the
         file is refused by name below. */
      if (rec.cells.length > headers.length) { wrongShapeRows++; continue; }
      var rowBlank = rec.cells.every(function (c) {
        return String(c == null ? '' : c).trim() === '';
      });
      if (rowBlank) continue; // a blank line is no shape at all
      var handle = cellAt(rec, col.handle).trim();
      if (handle !== '' && /[\s,]/.test(handle)) { wrongShapeRows++; continue; }
      acceptedRows++;
      if (handle === '') {
        /* No Handle — the row has no identity the checker can
           attach it to: no product to stand under, no variants
           to inventory. A row whose every cell is blank is a
           blank line and is skipped in silence, as blank lines
           should be. But a row carrying real data anywhere
           else — a title, a SKU, a quantity, a price — is a
           product the seller put there, and dropping it quietly
           manufactured an all-clear that never mentioned it:
           the Etsy side got exactly this protection in round 8
           (R8-1) and this side did not (round-9 marathon R9-1).
           It cannot stand among the products (no Handle to
           group it by), so it is counted here and the checker
           names the count in its notes. */
        var rowHasData = rec.cells.some(function (c) {
          return String(c == null ? '' : c).trim() !== '';
        });
        if (rowHasData) uncheckableRows++;
        continue;
      }
      var product = byHandle[handle];
      if (!product) {
        product = {
          handle: handle,
          title: '',
          variants: [],
          hasOptions: false,
          optionNames: []
        };
        byHandle[handle] = product;
        products.push(product);
      }
      var title = cellAt(rec, col.title).trim();
      if (title !== '' && product.title === '') product.title = title;

      var sku = cellAt(rec, col.sku);
      var optVals = [cellAt(rec, col.opt1Value), cellAt(rec, col.opt2Value), cellAt(rec, col.opt3Value)];
      var optNames = [cellAt(rec, col.opt1Name), cellAt(rec, col.opt2Name), cellAt(rec, col.opt3Name)];
      var priceRaw = cellAt(rec, col.price);

      // Image-only / extra rows carry no SKU, no option value, no price.
      var isDataRow = sku.trim() !== '' || optVals.some(function (v) { return v.trim() !== ''; }) ||
        priceRaw.trim() !== '';
      if (!isDataRow) continue;

      optNames.forEach(function (nm) {
        var t = nm.trim();
        if (t !== '' && product.optionNames.indexOf(t) === -1) product.optionNames.push(t);
      });

      var variant = {
        product: product,
        recordIndex: r,
        sku: sku,
        skuNorm: norm(sku),
        optionValues: optVals.map(function (v) { return v.trim(); }),
        price: parsePriceOrNull(priceRaw),
        priceRaw: priceRaw.trim(),
        qty: hasQtyColumn ? parseIntOrNull(cellAt(rec, col.qty)) : null,
        skuSpan: rec.spans[col.sku] || null,
        qtySpan: hasQtyColumn ? (rec.spans[col.qty] || null) : null
      };
      product.variants.push(variant);
      if (variant.skuNorm !== '') {
        (skuIndex[variant.skuNorm] = skuIndex[variant.skuNorm] || []).push(
          { product: product, variant: variant });
      }
    }

    products.forEach(function (p) {
      var first = p.variants[0];
      var nameSaysOptions = false;
      // A product "has options" when an option name isn't the placeholder,
      // a value isn't "Default Title", or it simply has several variants.
      for (var i = 0; i < p.variants.length; i++) {
        var rec = parsed.records[p.variants[i].recordIndex];
        var on = norm(cellAt(rec, col.opt1Name));
        var ov = norm(cellAt(rec, col.opt1Value));
        if ((on !== '' && on !== 'title') || (ov !== '' && ov !== norm('Default Title'))) nameSaysOptions = true;
      }
      p.hasOptions = nameSaysOptions || p.variants.length > 1;
      p.optionValueSet = {};
      p.variants.forEach(function (v) {
        v.optionValues.forEach(function (val) {
          if (val !== '' && norm(val) !== norm('Default Title')) p.optionValueSet[norm(val)] = val;
        });
      });
      void first;
    });

    if (wrongShapeRows > 0 && wrongShapeRows >= acceptedRows) {
      // The rows predominantly fit the OTHER platform's shape
      // (R12-1): verdicts over them would be manufactured, so
      // the file is refused by name rather than half-read.
      throw new Error('That doesn’t look like the Shopify products export — its rows don’t match ' +
        'its own header and look like rows from an Etsy listings file (titles where Shopify puts ' +
        'product handles). This slot needs the Shopify export — in Shopify: Products → Export → ' +
        '“All products”.');
    }
    if (!products.length) {
      throw new Error('That Shopify file has no products in it — the check needs one row per product. ' +
        'In Shopify: Products → Export → “All products”.');
    }

    return {
      products: products,
      byHandle: byHandle,
      skuIndex: skuIndex,
      headers: headers,
      source: parsed,
      hasQtyColumn: hasQtyColumn,
      // Whether the file carries a price column at all
      // (round-12 marathon R12-3). The Etsy parser has always
      // reported this for its side; without it here, a renamed
      // Shopify price column ("Cost") made every price parse
      // to null, the price comparison silently vanished, and a
      // listing with a real price difference walked away Safe.
      hasPriceColumn: col.price !== -1,
      currency: currency,
      rawText: text,
      // Rows that carry data but no Handle (round-9 marathon
      // R9-1, above) — counted, never silently dropped; the
      // checker names the count in its notes.
      uncheckableRows: uncheckableRows,
      // Header rows repeated mid-file (round-12 marathon
      // R12-2) — skipped as before, but counted so the checker
      // can name them instead of swallowing them in silence.
      repeatedHeaderRows: repeatedHeaderRows,
      // Rows that fail this file's own shape (round-12
      // marathon R12-1) — never turned into products; counted
      // so the checker can name them.
      wrongShapeRows: wrongShapeRows,
      // Same duplicated-header honesty as the Etsy side (R8-2):
      // the first of two same-named columns was used, and the
      // checker names the duplication in its notes.
      headerWarnings: duplicateHeaderWarnings(headers,
        Object.keys(SHOPIFY_COLS).map(function (k) { return SHOPIFY_COLS[k]; })
          .concat([['Currency', 'Variant Currency', 'Shop Currency']])),
      // Same damaged-quoting channel as the Etsy side (R6-4).
      parseWarnings: parsed.warnings || []
    };
  }

  SS.schemas = {
    norm: norm,
    stripInvisibles: stripInvisibles,
    parseEtsy: parseEtsy,
    parseShopify: parseShopify,
    findCol: findCol,
    parseIntOrNull: parseIntOrNull,
    parsePriceOrNull: parsePriceOrNull
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SS.schemas;
})(typeof window !== 'undefined' ? window : globalThis);
