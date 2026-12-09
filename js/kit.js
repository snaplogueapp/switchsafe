/* ============================================================
   SwitchSafe — kit.js
   The paid half: generators that turn a check result into the
   files that do the work. Everything is generated here, in the
   browser, from the seller's own two files. Nothing is uploaded.

   The corrected Shopify file is made by splicing single cells
   in the seller's original export text (spans recorded by the
   CSV parser), so every cell we did not mean to change stays
   byte-for-byte the seller's own. A human-readable list of
   every change travels with it, and the kit re-checks its own
   work before the seller ever sees a download button.
   ============================================================ */
(function (root) {
  'use strict';

  var SS = root.SS = root.SS || {};
  var csv = SS.csv, schemas = SS.schemas, check = SS.check;
  if (typeof require !== 'undefined') {
    if (!csv) { csv = require('./csv.js'); }
    if (!schemas) { schemas = require('./schemas.js'); }
    if (!check) { check = require('./check.js'); }
  }

  /* Apply the engine's queued fixes to the seller's original
     Shopify export text. Returns { text, changes } where changes
     is the human-readable diff: one entry per cell touched. */
  function buildCorrectedShopify(shopify, result) {
    var usable = result.fixes.filter(function (f) { return f.span; });
    var sorted = usable.slice().sort(function (a, b) { return b.span.start - a.span.start; });
    var text = shopify.rawText;
    sorted.forEach(function (f) { text = csv.spliceField(text, f.span, f.to); });
    var changes = usable.map(function (f) {
      return {
        handle: f.handle, field: f.field,
        from: f.from, to: f.to,
        description: f.field + ' on “' + f.handle + '”: ' +
          (f.from === '' ? '(blank)' : f.from) + ' → ' + f.to
      };
    });
    return { text: text, changes: changes };
  }

  /* Re-run the whole check against the corrected file, so the
     seller sees proof — not a promise — that the fixes landed. */
  function validateCorrected(etsy, shopify, opts, correctedText) {
    var reparsed = schemas.parseShopify(correctedText);
    var after = check.runCheck(etsy, reparsed, opts);
    return after;
  }

  /* The Etsy fix list carries ONLY the problems the seller fixes
     by hand on the Etsy side (round-2 marathon N4). Never in it:
     Shopify-only rows, stock counts (the reconciliation file's
     job), prices (the seller sets those, the kit never does),
     unconfirmed title guesses, or a SKU rewrite the corrected
     Shopify file already performs — that change travels in the
     corrected file's own change summary instead. */
  function buildFixList(result) {
    var rows = [['Problem', 'Etsy listing', 'SKU (Etsy)', 'SKU (Shopify)', 'Shopify product', 'What to do', 'Done']];
    // Single-pair SKU rewrites the kit has queued for the corrected
    // file, as handle|from|to. A problem the file already fixes is
    // not a hand fix. Blank-from writes (a missing Shopify SKU
    // being filled in) are deliberately NOT counted here: that
    // problem is carried by its own "SKU missing" row below.
    var rewritten = {};
    (result.fixes || []).forEach(function (f) {
      if (f.type === 'sku' && f.from !== '') {
        rewritten[f.handle + '|' + f.from + '|' + f.to] = 1;
      }
    });
    // A confirmed pair whose one Shopify variant has no SKU at all
    // also trips the general "SKUs don't match" row — the same
    // single problem counted twice. The precise "SKU missing" row
    // carries it, so the general row is dropped for that listing.
    var blankSkuPair = {};
    result.issues.forEach(function (i) {
      if (i.kind === 'shopify-no-sku' && i.etsyIndex != null) blankSkuPair[i.etsyIndex] = 1;
    });
    var HAND_FIX = {
      'no-sku': 1, 'no-match-etsy': 1, 'duplicate-sku': 1,
      'variant-structure': 1, 'variation-values': 1
    };
    result.issues.forEach(function (i) {
      var include = !!HAND_FIX[i.kind];
      if (i.kind === 'shopify-no-sku') include = i.etsyIndex != null;
      if (i.kind === 'sku-case-space' || i.kind === 'sku-different') {
        include = !rewritten[i.handle + '|' + i.skuShopify + '|' + i.skuEtsy] &&
          !(i.kind === 'sku-different' && i.etsyIndex != null && blankSkuPair[i.etsyIndex]);
      }
      if (!include) return;
      rows.push([
        i.label,
        i.etsyIndex != null ? i.title : '',
        i.skuEtsy || '',
        i.skuShopify || '',
        i.etsyIndex == null ? i.title : (i.handle || ''),
        i.fix,
        ''
      ]);
    });
    return csv.toCSV(rows);
  }

  function buildStockFile(result) {
    var rows = [['SKU', 'Product', 'Etsy quantity', 'Shopify quantity', 'Agreed quantity', 'Note']];
    // Every row names the shop the seller chose to trust — the
    // disagreed rows because that choice settled them, and the
    // agreement rows too: their agreed count still FOLLOWS the
    // trusted shop, and a clean shop (all rows agreeing) must
    // not be the one place the source goes unnamed (round-2 N5
    // as completed by round-7 marathon R7-2).
    var trusted = result.truth === 'shopify' ? 'Shopify' : 'Etsy';
    result.stockRows.forEach(function (r) {
      rows.push([
        r.sku, r.title,
        r.etsyQty == null ? '' : String(r.etsyQty),
        r.shopifyQty == null ? '' : String(r.shopifyQty),
        r.agreed == null ? '' : String(r.agreed),
        r.basis + (r.etsyQty === r.shopifyQty
          ? ' — counts already agree; agreed count follows ' + trusted +
            ', the shop you chose to trust'
          : ' — counts disagreed; agreed count follows ' + trusted +
            ', the shop you chose to trust')
      ]);
    });
    return csv.toCSV(rows);
  }

  function icsEscape(s) {
    return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }
  function icsStamp(d) {
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + 'T' +
      p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
  }

  function buildICS(now) {
    var stamp = icsStamp(now || new Date());
    // All-day events carry an explicit DTEND (the following day,
    // DATE form) — RFC 5545 lets it be omitted, but explicit beats
    // every calendar app's guesswork (round-2 marathon N6).
    function nextDay(date) {
      var d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8) + 1));
      function p(x) { return (x < 10 ? '0' : '') + x; }
      return '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
    }
    function event(uid, date, summary, description) {
      return [
        'BEGIN:VEVENT',
        'UID:' + uid,
        'DTSTAMP:' + stamp,
        'DTSTART;VALUE=DATE:' + date,
        'DTEND;VALUE=DATE:' + nextDay(date),
        'SUMMARY:' + icsEscape(summary),
        'DESCRIPTION:' + icsEscape(description),
        'BEGIN:VALARM', 'TRIGGER:-P7D', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEscape(summary), 'END:VALARM',
        'BEGIN:VALARM', 'TRIGGER:-P1D', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEscape(summary), 'END:VALARM',
        'END:VEVENT'
      ];
    }
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SwitchSafe//Move dates//EN',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH']
      .concat(event('switchsafe-switch-day-20270115@switchsafe', '20270115',
        'Switch day: move your Etsy sync off Marketplace Connect',
        'Aim to be fully switched by today, while Marketplace Connect still syncs and you can compare both sides. Turn Etsy off in Marketplace Connect once your new app is linked and tested.'))
      .concat(event('switchsafe-cutoff-20270129@switchsafe', '20270129',
        'Marketplace Connect stops syncing Etsy today',
        'After today, orders, inventory and listing updates stop flowing between Etsy and Shopify through Marketplace Connect.'))
      .concat(['END:VCALENDAR']);
    return lines.join('\r\n') + '\r\n';
  }

  /* The move order, in our own words. Rendered into the printable
     checklist by the page; the order is the safety. */
  var MOVE_STEPS = [
    { when: 'Today', title: 'Download fresh copies of both files',
      body: 'Etsy: Shop Manager → Settings → Options → Download Data → “Currently for sale listings”. Shopify: Products → Export → “All products”. Work from fresh files, not last month’s.' },
    { when: 'Today', title: 'Run the free check and read every line',
      body: 'Know your numbers before anything changes: how many listings will link, how many won’t, and which stock counts disagree.' },
    { when: 'This week', title: 'Fix the Etsy-side problems by hand',
      body: 'Work down the fix list inside Etsy: add missing SKUs, give duplicated SKUs a unique home, rebuild any listing whose structure differs from its Shopify twin.' },
    { when: 'This week', title: 'Import the corrected Shopify file',
      body: 'Shopify: Products → Import, choose the corrected file, and tick the option to overwrite products with the same handle. Only the cells listed in the kit’s change summary are different — everything else is your own file, untouched.' },
    { when: 'This week', title: 'Run the check again',
      body: 'Export from Shopify once more and re-run the check. Aim for every listing Safe before you connect anything.' },
    { when: 'This week', title: 'Settle the stock counts',
      body: 'Use the reconciliation file: one agreed count per product, from the shop you trust. Load those counts into your new sync app when you connect it.' },
    { when: 'Switch week', title: 'Install your new sync app — carefully',
      body: 'In its settings, choose to link or match by SKU, and turn OFF any option that creates new listings automatically. An app that creates duplicates is worse than no app.' },
    { when: 'Switch week', title: 'Link one product first',
      body: 'Pick one simple product. Link it, then check its title, price and stock on both sides before you link anything else.' },
    { when: 'Switch week', title: 'Link everything, then test an order end to end',
      body: 'Place a small real order on one shop and watch it appear in the other. Check the stock count moves on both sides.' },
    { when: 'By 15 Jan 2027', title: 'Turn Etsy off in Marketplace Connect',
      body: 'Be fully switched by today, while Marketplace Connect still syncs and you can still compare both sides. From here, your new app is the only bridge.' },
    { when: '29 Jan 2027', title: 'The cutoff',
      body: 'Marketplace Connect stops syncing Etsy: orders, inventory and listing updates stop flowing. If you followed this list, today is a non-event.' }
  ];

  SS.kit = {
    buildCorrectedShopify: buildCorrectedShopify,
    validateCorrected: validateCorrected,
    buildFixList: buildFixList,
    buildStockFile: buildStockFile,
    buildICS: buildICS,
    MOVE_STEPS: MOVE_STEPS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SS.kit;
})(typeof window !== 'undefined' ? window : globalThis);
