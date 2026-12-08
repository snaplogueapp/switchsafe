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

  /* The comparison form for SKUs, headers and option values:
     case and spaces — leading, trailing or between the letters —
     never make two of these different things. "MY SKU 1" and
     "MYSKU1" are the same SKU typed two ways, and the checker
     promises to catch exactly that. Anything beyond case/spaces
     (a hyphen, a digit, a letter) still separates two SKUs. */
  function norm(s) { return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ''); }

  /* Find a column index by trying synonyms, case-insensitively. */
  function findCol(headers, synonyms) {
    var lowered = headers.map(function (h) { return norm(h); });
    for (var k = 0; k < synonyms.length; k++) {
      var idx = lowered.indexOf(norm(synonyms[k]));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function cellAt(record, idx) {
    if (idx < 0 || !record) return '';
    var v = record.cells[idx];
    return v == null ? '' : String(v);
  }

  function parseIntOrNull(s) {
    if (s == null) return null;
    var t = String(s).trim();
    if (t === '') return null;
    var v = parseInt(t, 10);
    return isNaN(v) ? null : v;
  }

  function parsePriceOrNull(s) {
    if (s == null) return null;
    var t = String(s).trim().replace(/,/g, '');
    if (t === '') return null;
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
    for (var r = 1; r < parsed.records.length; r++) {
      var rec = parsed.records[r];
      var title = cellAt(rec, col.title).trim();
      if (title === '' && cellAt(rec, col.sku).trim() === '') continue; // blank line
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
    if (!listings.length) {
      throw new Error('That Etsy file has no listings in it — the check needs one row per listing. ' +
        'If your shop does have listings, check you picked the “Currently for sale listings” download.');
    }
    return { listings: listings, headers: headers, source: parsed };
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
        var cv = cellAt(parsed.records[cr], currencyCol).trim();
        if (cv !== '') { currency = cv; break; }
      }
    }
    var products = [];
    var byHandle = {};
    var skuIndex = {}; // norm -> [ {product, variant} ]

    for (var r = 1; r < parsed.records.length; r++) {
      var rec = parsed.records[r];
      var handle = cellAt(rec, col.handle).trim();
      if (handle === '') continue;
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
      currency: currency,
      rawText: text
    };
  }

  SS.schemas = {
    norm: norm,
    parseEtsy: parseEtsy,
    parseShopify: parseShopify,
    findCol: findCol
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SS.schemas;
})(typeof window !== 'undefined' ? window : globalThis);
