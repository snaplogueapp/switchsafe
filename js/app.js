/* ============================================================
   SwitchSafe — app.js
   Page wiring: file intake, the free check, the results, the
   seller-confirmed title pairs, and the key-gated kit.
   All data work is delegated to the engine modules
   (schemas / check / kit / license) — this file only moves
   pixels and state. Files are read with the browser's own
   file APIs and never sent anywhere.
   ============================================================ */
(function () {
  'use strict';

  var SS = window.SS;
  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  /* "1 listing" / "2 listings" — the count sentences on the
     intake cards and the kit download rows take the singular
     for a count of one, the same handling the results banner
     and checklist already had (round-12 marathon R12-6). */
  function countNoun(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }
  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ---------------- state ---------------- */
  var state = {
    mode: 'example', // 'example' | 'files'
    // What each slot actually holds: the worked example, one of
    // the seller's real files, or nothing. Tracked per slot
    // because the two slots change independently — one real file
    // in, the other side still the example is exactly the state
    // that used to run a seller's real file against the made-up
    // shop and present the verdicts as theirs (round-5 R5-1).
    slotKind: { etsy: 'example', shopify: 'example' }, // 'example' | 'real' | 'none'
    etsyText: null, shopifyText: null,
    etsy: null, shopify: null,
    fileInfo: { etsy: null, shopify: null },
    confirmedPairs: [], dismissedPairs: [],
    truth: 'etsy',
    result: null,
    // The mode the DISPLAYED result was computed in. A result run
    // on the seller's real files describes that exact pair of
    // files; the moment either slot changes, those verdicts are
    // stale and must come off the screen (round-7 marathon R7-1).
    // The worked example's results are exempt: they stay up,
    // honestly labelled as the example, until a real check runs.
    resultMode: null,
    unlocked: false,
    kitFiles: null
  };

  /* ---------------- deadline pill (date-driven, never a stale lie) ---------------- */
  (function deadline() {
    var now = new Date();
    var cutoff = new Date(2027, 0, 29, 23, 59, 59);
    if (now > cutoff) {
      $('deadline-pill').classList.add('is-passed');
      $('deadline-text').textContent = 'Etsy sync ended 29 Jan 2027';
    }
  })();

  /* ---------------- dropzones ---------------- */
  var dz = {
    etsy: { zone: $('dz-etsy'), input: $('file-etsy'), kind: 'etsy' },
    shopify: { zone: $('dz-shopify'), input: $('file-shopify'), kind: 'shopify' }
  };
  var DZ_EMPTY = {};
  Object.keys(dz).forEach(function (k) { DZ_EMPTY[k] = dz[k].zone.innerHTML; });

  function setZoneError(d, message) {
    d.zone.classList.add('has-error');
    var help = d.zone.querySelector('.dz-help');
    var msg = document.createElement('p');
    msg.className = 'dz-error-msg'; msg.textContent = message;
    if (help) d.zone.insertBefore(msg, help); else d.zone.appendChild(msg);
  }
  function resetZone(d) {
    // Emptying a slot retires any result the old pair produced (R7-1).
    invalidateStaleResults();
    d.zone.className = 'dropzone';
    d.zone.innerHTML = DZ_EMPTY[d.kind];
    d.input = d.zone.querySelector('input[type=file]');
    wireZone(d);
    state.fileInfo[d.kind] = null;
    if (d.kind === 'etsy') { state.etsyText = null; state.etsy = null; }
    else { state.shopifyText = null; state.shopify = null; }
    state.slotKind[d.kind] = 'none';
    // Pair decisions name listings and products in the files they
    // were made on; with a slot emptied they point at nothing (R5-1).
    state.confirmedPairs = []; state.dismissedPairs = [];
    refreshCheckButton();
  }
  function setZoneFile(d, fileName, sizeText, detailText) {
    d.zone.className = 'dropzone has-file';
    d.zone.innerHTML =
      '<div class="file-card"><div class="file-meta">' +
      '<p class="file-name">' + esc(fileName) + '</p>' +
      '<p class="file-detail">' + esc(detailText) + (sizeText ? ' · ' + esc(sizeText) : '') + '</p>' +
      '<p class="dz-privacy"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 L19 5.5 V11 C19 16 16 19.4 12 21 C8 19.4 5 16 5 11 V5.5 Z"/></svg> Processed on this device</p>' +
      '</div><button class="file-remove" type="button" aria-label="Remove this file">×</button></div>';
    d.zone.querySelector('.file-remove').addEventListener('click', function (ev) {
      ev.stopPropagation(); resetZone(d);
    });
  }

  function handleFile(d, file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var text = String(reader.result || '');
      var otherText = d.kind === 'etsy' ? state.shopifyText : state.etsyText;
      if (otherText !== null && otherText === text) {
        resetZone(d);
        setZoneError(d, 'That’s the same file as the one in the other slot. The check needs two ' +
          'different files: your Etsy listings export in one slot, your Shopify products export in the other.');
        return;
      }
      // A dropped file whose bytes ARE the worked example is the
      // worked example, whatever name it arrives under: the
      // example's own export, re-saved and dropped back in, must
      // not be dressed up as the seller's shop — its verdicts
      // would be presented as theirs with the example label gone
      // (round-10 marathon R10-1). Byte-identity is the whole
      // test, against either slot's example: a real export that
      // merely resembles the example is still the seller's file.
      // (Content matching the OTHER platform's example never
      // reaches the classification below — its own parser refuses
      // it by name first, as any wrong-platform file is refused.)
      var isExample = text === SS.example.etsyCSV || text === SS.example.shopifyCSV;
      try {
        var parsed = d.kind === 'etsy' ? SS.schemas.parseEtsy(text) : SS.schemas.parseShopify(text);
        // A new file in a slot retires any result the old pair
        // produced — those verdicts belong to files that are no
        // longer both on the screen (R7-1).
        invalidateStaleResults();
        if (d.kind === 'etsy') {
          state.etsyText = text; state.etsy = parsed;
          setZoneFile(d, file.name, fmtBytes(file.size),
            countNoun(parsed.listings.length, 'listing', 'listings') + (isExample
              ? ' · this is the worked example'
              : ' · read just now'));
        } else {
          state.shopifyText = text; state.shopify = parsed;
          var variants = parsed.products.reduce(function (a, p) { return a + p.variants.length; }, 0);
          setZoneFile(d, file.name, fmtBytes(file.size),
            countNoun(parsed.products.length, 'product', 'products') + ' · ' +
            countNoun(variants, 'variant', 'variants') + (isExample
              ? ' · this is the worked example'
              : ' · read just now'));
        }
        // The slot holds what the file actually is: example
        // content keeps the example kind, so the R5-1 guards —
        // Run arming, the tool note, the results label — treat
        // it as the example it is (R10-1).
        state.slotKind[d.kind] = isExample ? 'example' : 'real';
        // A new file in a slot retires every pair decision: they
        // name listings and products in the previous file (R5-1).
        state.confirmedPairs = []; state.dismissedPairs = [];
        state.fileInfo[d.kind] = { name: file.name };
        // The page is in 'files' mode only while at least one
        // slot holds a real file; a pair made of nothing but the
        // worked example — however its bytes arrived — is the
        // demo, and its results keep the example label (R10-1).
        state.mode = (state.slotKind.etsy === 'real' || state.slotKind.shopify === 'real')
          ? 'files' : 'example';
        if (!isExample) $('btn-example').hidden = false;
        refreshCheckButton();
      } catch (err) {
        resetZone(d);
        setZoneError(d, err.message || 'That file could not be read as a CSV.');
      }
    };
    reader.onerror = function () { resetZone(d); setZoneError(d, 'That file could not be read.'); };
    reader.readAsText(file);
  }

  function wireZone(d) {
    var zone = d.zone;
    var input = zone.querySelector('input[type=file]');
    d.input = input;
    zone.addEventListener('click', function () {
      if (!zone.classList.contains('has-file')) input.click();
    });
    zone.addEventListener('keydown', function (ev) {
      if ((ev.key === 'Enter' || ev.key === ' ') && !zone.classList.contains('has-file')) {
        ev.preventDefault(); input.click();
      }
    });
    input.addEventListener('change', function () {
      if (input.files && input.files[0]) handleFile(d, input.files[0]);
      input.value = '';
    });
    ['dragenter', 'dragover'].forEach(function (evt) {
      zone.addEventListener(evt, function (ev) {
        ev.preventDefault(); ev.stopPropagation(); zone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (evt) {
      zone.addEventListener(evt, function (ev) {
        ev.preventDefault(); ev.stopPropagation(); zone.classList.remove('is-dragover');
      });
    });
    zone.addEventListener('drop', function (ev) {
      var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) handleFile(d, f);
    });
  }
  Object.keys(dz).forEach(function (k) { wireZone(dz[k]); });
  // Swallow stray whole-page drops so a missed dropzone never navigates away.
  ['dragover', 'drop'].forEach(function (evt) {
    window.addEventListener(evt, function (ev) { ev.preventDefault(); });
  });

  /* A check may only ever run on two files of the same kind:
     both the seller's real files, or both halves of the worked
     example. In a mixed state — one real file in, the other side
     still the example — no control (Run button, truth chooser,
     pair buttons) may run the engine, or the seller is shown
     verdicts for a shop that is half theirs and half made up
     (round-5 marathon R5-1). */
  function slotsComparable() {
    if (!state.etsy || !state.shopify) return false;
    var k = state.slotKind;
    return (k.etsy === 'real' && k.shopify === 'real') ||
      (k.etsy === 'example' && k.shopify === 'example');
  }

  function refreshCheckButton() {
    var kinds = state.slotKind;
    var bothExample = kinds.etsy === 'example' && kinds.shopify === 'example';
    var ready = state.mode === 'files' &&
      kinds.etsy === 'real' && kinds.shopify === 'real' &&
      !!(state.etsy && state.shopify);
    $('btn-check').disabled = !ready;
    var note;
    if (bothExample) {
      note = 'You’re looking at the worked example below. Add your two files to run yours.';
    } else if (ready) {
      note = 'Both files are in. Nothing leaves this device when you run it.';
    } else {
      var exampleSide = kinds.etsy === 'example' ? 'Etsy' : (kinds.shopify === 'example' ? 'Shopify' : null);
      var realSide = kinds.etsy === 'real' ? 'Etsy' : (kinds.shopify === 'real' ? 'Shopify' : null);
      if (exampleSide && realSide) {
        // One real file in, the other side still holding the
        // worked example: say exactly that, and ask for the
        // second real file. "Both files are in" here was the lie
        // that armed the mixed check (R5-1).
        note = 'Your ' + realSide + ' file is in — but the ' + exampleSide +
          ' side is still the worked example. Add your real ' + exampleSide +
          ' file to run the check on your own shop.';
      } else if (exampleSide) {
        note = 'The ' + exampleSide + ' side is still the worked example. Add both of your real files to run yours.';
      } else if (realSide) {
        note = 'One more file to go.';
      } else {
        note = 'Takes about a minute. No account, no card, no upload.';
      }
    }
    $('tool-note').textContent = note;
  }

  /* ---------------- running the check ---------------- */
  function currentOpts() {
    return {
      truth: state.truth,
      confirmedPairs: state.confirmedPairs,
      dismissedPairs: state.dismissedPairs
    };
  }
  function runEngine() {
    state.result = SS.check.runCheck(state.etsy, state.shopify, currentOpts());
    return state.result;
  }
  function tickProgress(doneUpto) {
    var items = $('progress-steps').querySelectorAll('li');
    items.forEach(function (li, i) {
      li.classList.toggle('is-done', i < doneUpto);
      li.classList.toggle('is-current', i === doneUpto);
      var dot = li.querySelector('.p-dot');
      if (dot) dot.textContent = i < doneUpto ? '✓' : '';
    });
    $('progress-bar').querySelector('i').style.width = (doneUpto / 3 * 100) + '%';
  }
  /* One painted frame — just enough for the progress steps to be
     seen before the (synchronous) engine runs. The steps tick when
     the work they name actually happens; there are no staged waits. */
  function nextPaint() {
    return new Promise(function (res) {
      if (window.requestAnimationFrame) {
        requestAnimationFrame(function () { setTimeout(res, 0); });
      } else {
        setTimeout(res, 0);
      }
    });
  }

  /* Bringing the results into view animates the scroll — unless
     the seller's system asks for reduced motion, in which case
     the jump is instant. The CSS kill-switch and interact.js
     already honour that flag; these two scrollIntoView calls
     were the last places asking for 'smooth' unconditionally
     (round-6 marathon R6-6). */
  function scrollToResults() {
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* older browser */ }
    $('results').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }

  async function runCheckWithProgress() {
    var steps = $('progress-steps'), bar = $('progress-bar');
    steps.classList.add('is-active'); bar.classList.add('is-active');
    tickProgress(1); // the files were read when they were added — step 1 is already true
    await nextPaint();
    tickProgress(2); // matching by SKU and comparing counts happen inside the engine
    await nextPaint();
    runEngine();
    tickProgress(3);
    renderResults();
    steps.classList.remove('is-active'); bar.classList.remove('is-active');
    if (state.unlocked) generateKit();
    scrollToResults();
  }

  $('btn-check').addEventListener('click', function () {
    if (slotsComparable()) runCheckWithProgress();
  });

  $('btn-example').addEventListener('click', function () {
    Object.keys(dz).forEach(function (k) { resetZone(dz[k]); });
    loadExample();
    $('btn-example').hidden = true;
    scrollToResults();
  });

  /* ---------------- kit card framing (DESIGN.md §6) ----------------
     A clean shop is told the truth everywhere, the kit card
     included: its headline softens to "You're in good shape" and
     it sells only the convenience of the paperwork — never a fix
     that isn't needed. Any result with problems restores the
     card's usual framing, word for word. */
  var kitCardEl = document.querySelector('.kit-card');
  var kitHeadingEl = $('kit-heading');
  var kitIntroEl = $('kit-intro');
  var kitDefaultText = {
    heading: kitHeadingEl ? kitHeadingEl.textContent : '',
    intro: kitIntroEl ? kitIntroEl.textContent : ''
  };
  function reframeKitCard(clean) {
    if (!kitCardEl || !kitHeadingEl || !kitIntroEl) return;
    kitCardEl.classList.toggle('is-clean', !!clean);
    kitHeadingEl.textContent = clean ? 'You’re in good shape' : kitDefaultText.heading;
    kitIntroEl.textContent = clean
      ? 'Your listings line up and your stock counts agree — there is nothing here for the kit to fix. ' +
        'If you’d like the paperwork done anyway, the kit will write the reconciled stock file and the ' +
        'printable move checklist from the files you just checked. A convenience, not a cure.'
      : kitDefaultText.intro;
  }

  /* ---------------- stale results (R7-1) ----------------
     Results computed from the seller's real files belong to
     that exact pair. If either slot then changes — a file
     removed, a new file accepted — the old verdict banner, the
     old problem rows and the kit files built from them would
     sit there looking current against a pair they never
     checked. Take the whole results section back to its
     pre-run state instead: hidden, emptied, kit downloads
     withdrawn, kit card back to its default framing. The next
     Run rebuilds everything from the files actually present. */
  function clearResults() {
    state.result = null;
    state.resultMode = null;
    state.kitFiles = null;
    $('results').hidden = true;
    $('example-note').hidden = true;
    $('verdict').innerHTML = '';
    $('stat-cards').innerHTML = '';
    $('results-body').innerHTML = '';
    $('verdicts-body').innerHTML = '';
    $('sticky-summary').innerHTML = '';
    $('downloads').hidden = true;
    // The "✓ Kit unlocked" line belongs to the downloads it
    // points at: while they are withdrawn it must not sit there
    // announcing files that are not on the page (round-8
    // marathon caveat). generateKit() shows it again when the
    // kit is rebuilt for the files actually present.
    $('key-success').hidden = true;
    $('dl-rows').innerHTML = '';
    $('diff-summary').textContent = '';
    $('diff-details').hidden = true;
    $('diff-list').innerHTML = '';
    $('recheck-line').textContent = '';
    reframeKitCard(false);
  }
  function invalidateStaleResults() {
    if (state.result && state.resultMode === 'files') clearResults();
  }

  /* ---------------- results rendering ---------------- */
  var BADGE = {
    bad: ['badge-bad', 'Won’t link'],
    'stock-diff': ['badge-warn', 'Stock differs'],
    'price-diff': ['badge-warn', 'Prices differ'],
    'title-only': ['badge-info', 'Check by eye'],
    'no-match-shopify': ['badge-info', 'No match'],
    warn: ['badge-warn', 'Fix first']
  };
  function badgeFor(issue) {
    if (issue.severity === 'bad') return BADGE.bad;
    return BADGE[issue.kind] || BADGE.warn;
  }
  function rowClass(issue) {
    if (issue.severity === 'bad') return 'row-bad';
    if (issue.kind === 'title-only' || issue.kind === 'no-match-shopify') return 'row-info';
    return 'row-warn';
  }

  function renderResults() {
    var r = state.result;
    if (!r) return;
    state.resultMode = state.mode;
    var s = r.stats;
    var need = s.fixFirst + s.willBreak;
    /* Problems that live ONLY on the Shopify side — a SKU no Etsy
       listing carries, a Shopify variant with no SKU — belong to
       no Etsy listing, so `need` is 0 while the shop still has
       open problem rows. They count toward "needs attention":
       without them in the test, such a shop was told "clean"
       while its own results table listed problems (round-2
       marathon N2b). */
    var openShopify = r.issues.filter(function (i) { return i.etsyIndex == null; }).length;
    var hasProblems = need > 0 || openShopify > 0;
    $('results').hidden = false;
    $('example-note').hidden = state.mode !== 'example';

    /* A result holding no listings at all is NOT an all-clear:
       nothing was checked, so nothing may be called safe. Both
       parsers refuse an empty file before a zero result can
       arise today, but the render layer does not lean on that —
       without this guard a zero result fell into the clean
       branch below and announced "All 0 listings line up…
       You're safe to switch" (round-6 marathon R6-2). Say what
       actually happened, in every panel the clean branch would
       have written. */
    if (s.etsyListings === 0) {
      var vz = $('verdict');
      vz.className = 'verdict is-problems';
      vz.innerHTML =
        '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#8A5A12" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 4 L22 20 H2 Z"/><path d="M12 10 V14"/><circle cx="12" cy="17" r=".5" fill="#8A5A12"/></svg>' +
        '<div><h2>No listings were checked.</h2>' +
        '<p>The Etsy file behind this result had no listings in it, so there is nothing to report — nothing matched, nothing failed, nothing was verified. Add the Etsy listings file that holds your listings and run the check again.</p>' +
        r.notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') +
        '</div>';
      $('stat-cards').innerHTML =
        '<div class="stat is-ok"><p class="stat-num">0</p><p class="stat-label">Will link</p><p class="stat-sub">Nothing was checked</p></div>' +
        '<div class="stat is-bad"><p class="stat-num">0</p><p class="stat-label">Won’t link</p><p class="stat-sub">Nothing was checked</p></div>' +
        '<div class="stat is-warn"><p class="stat-num">0</p><p class="stat-label">Stock differs</p><p class="stat-sub">Nothing was checked</p></div>';
      $('results-body').innerHTML =
        '<tr><td colspan="4">Nothing was checked — the Etsy file had no listings in it.</td></tr>';
      $('verdicts-body').innerHTML = '';
      $('sticky-summary').innerHTML =
        '<p><strong>Nothing checked — no listings in the Etsy file</strong></p>' +
        '<span>Nothing to fix — and nothing verified. The kit has nothing to do here.</span>';
      reframeKitCard(false);
      return;
    }

    /* verdict banner — copy deck §3 */
    var v = $('verdict');
    if (!hasProblems) {
      v.className = 'verdict is-clean';
      v.innerHTML =
        '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#1E5631" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 12.5 L11 15 L15.5 9.5"/></svg>' +
        '<div><h2>All ' + s.etsyListings + (s.etsyListings === 1 ? ' listing lines up.' : ' listings line up.') + '</h2>' +
        '<p>Nothing to fix — you don’t need the kit. Switch whenever you’re ready.</p>' +
        // Notes belong on the clean banner too: a comparison that
        // could not run (a missing column, a stock-less export)
        // must be said out loud even when everything else lines
        // up — printing it only beside problems hid it exactly
        // where it mattered (round-5 marathon R5-2).
        r.notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') +
        '</div>';
    } else {
      v.className = 'verdict is-problems';
      v.innerHTML =
        '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#8A5A12" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 4 L22 20 H2 Z"/><path d="M12 10 V14"/><circle cx="12" cy="17" r=".5" fill="#8A5A12"/></svg>' +
        '<div><h2>' + (need > 0
          ? need + (need === 1 ? ' listing needs' : ' listings need') + ' attention before you switch.'
          : 'Your Etsy listings line up — but ' + openShopify + ' Shopify ' +
            (openShopify === 1 ? 'row has' : 'rows have') + ' no Etsy match.') + '</h2>' +
        '<p>' + (need > 0
          ? s.linked + ' of ' + s.etsyListings + ' will link cleanly today.'
          : 'Every Etsy listing will link cleanly today. The problem rows below live on the ' +
            'Shopify side — a SKU no Etsy listing carries, or a variant with no SKU at all. ' +
            'If each one is there on purpose, you are safe to switch; if not, its row names the fix.') + '</p>' +
        r.notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') +
        '</div>';
    }

    /* stat cards */
    $('stat-cards').innerHTML =
      '<div class="stat is-ok"><p class="stat-num">' + s.linked + '</p><p class="stat-label">Will link</p><p class="stat-sub">Matched by SKU, ready to sync</p></div>' +
      '<div class="stat is-bad"><p class="stat-num">' + s.willBreak + '</p><p class="stat-label">Won’t link</p><p class="stat-sub">Missing SKUs and mismatches, named below</p></div>' +
      '<div class="stat is-warn"><p class="stat-num">' + s.stockDiffListings + '</p><p class="stat-label">Stock differs</p><p class="stat-sub">Counts that disagree between your shops</p></div>';

    /* problem table */
    var openPairs = {};
    r.probable.forEach(function (p) { if (p.state === 'open') openPairs[p.etsy] = p; });
    var body = $('results-body');
    body.innerHTML = '';
    if (!r.issues.length) {
      body.innerHTML = '<tr><td colspan="4">Nothing. Every listing matched, every count agreed. You’re safe to switch.</td></tr>';
    }
    r.issues.forEach(function (issue) {
      var b = badgeFor(issue);
      var skuShown = issue.skuEtsy || issue.skuShopify || '— none —';
      var tr = document.createElement('tr');
      tr.className = rowClass(issue);
      var pair = issue.kind === 'title-only' && issue.etsyIndex != null ? openPairs[issue.etsyIndex] : null;
      tr.innerHTML =
        '<td><span class="listing-name">' + esc(issue.title) + '</span><br>' +
        '<span class="badge ' + b[0] + '">' + b[1] + '</span>' +
        (issue.label ? ' <span class="badge badge-file">' + esc(issue.label) + '</span>' : '') + '</td>' +
        '<td><span class="sku">' + esc(skuShown) + '</span></td>' +
        '<td>' + esc(issue.found) + '</td>' +
        '<td class="fix-text">' + esc(issue.fix) +
        (pair
          ? '<span class="pair-actions">' +
            '<button class="btn btn-primary btn-small" type="button" data-confirm="' + pair.etsy + '|' + esc(pair.handle) + '">Yes — same product</button>' +
            '<button class="btn btn-secondary btn-small" type="button" data-dismiss="' + pair.etsy + '|' + esc(pair.handle) + '">Not the same</button></span>'
          : '') +
        '</td>';
      body.appendChild(tr);
    });

    /* every listing's verdict */
    var vb = $('verdicts-body');
    vb.innerHTML = '';
    r.listings.forEach(function (l) {
      var tr = document.createElement('tr');
      var badge = l.verdict === 'safe'
        ? '<span class="badge badge-ok">Safe</span>'
        : l.verdict === 'fix'
          ? '<span class="badge badge-warn">Fix first</span>'
          : '<span class="badge badge-bad">Will break</span>';
      tr.innerHTML = '<td><span class="listing-name">' + esc(l.title) + '</span></td><td>' + badge + '</td>';
      vb.appendChild(tr);
    });

    /* sticky summary — copy deck §3 button text */
    var fixLine = need > 0
      ? need + ' to fix'
      : (openShopify > 0
        ? openShopify + ' Shopify ' + (openShopify === 1 ? 'row' : 'rows') + ' to check'
        : '0 to fix');
    $('sticky-summary').innerHTML =
      '<p><strong>' + fixLine + ' · ' + s.stockDiffListings +
      (s.stockDiffListings === 1 ? ' stock count' : ' stock counts') + ' to settle</strong></p>' +
      (hasProblems
        ? '<a class="btn btn-primary" href="#kit">Fix all of it — get the kit, $39 once</a>'
        : '<span>Nothing to fix — the kit has nothing to do here.</span>');

    /* the kit card tells the same truth as the banner (DESIGN.md §6) */
    reframeKitCard(!hasProblems);
  }

  /* confirm / dismiss a probable pair, then re-run everything */
  $('results-body').addEventListener('click', function (ev) {
    var c = ev.target.closest('[data-confirm]');
    var d = ev.target.closest('[data-dismiss]');
    if (!c && !d) return;
    if (!slotsComparable()) return; // never re-run a mixed pair of files (R5-1)
    var raw = (c || d).getAttribute('data-confirm') || (c || d).getAttribute('data-dismiss');
    var parts = raw.split('|');
    var pair = { etsy: parseInt(parts[0], 10), handle: parts.slice(1).join('|') };
    if (c) state.confirmedPairs.push(pair);
    else state.dismissedPairs.push(pair);
    runEngine();
    renderResults();
    if (state.unlocked) generateKit();
  });

  /* source-of-truth chooser */
  $('truth-row').addEventListener('change', function (ev) {
    if (ev.target.name !== 'truth') return;
    state.truth = ev.target.value;
    if (slotsComparable()) {
      runEngine(); renderResults();
      if (state.unlocked) generateKit();
    }
  });

  /* ---------------- the kit ---------------- */
  function generateKit() {
    var r = state.result;
    if (!r || !state.shopify) return;
    var corrected = SS.kit.buildCorrectedShopify(state.shopify, r);
    var after = SS.kit.validateCorrected(state.etsy, state.shopify, currentOpts(), corrected.text);
    var fixList = SS.kit.buildFixList(r);
    // The fix list holds only the Etsy-side hand fixes, so its
    // count is read from the file itself — never the raw issue
    // count, which would overstate what is in it.
    var fixListRows = Math.max(0, SS.csv.parse(fixList).records.length - 1);
    var stockFile = SS.kit.buildStockFile(r);
    var ics = SS.kit.buildICS(new Date());
    state.kitFiles = {
      correctedText: corrected.text,
      changes: corrected.changes,
      before: r, after: after,
      files: [
        { name: 'shopify_products_corrected.csv', text: corrected.text, badge: 'CSV',
          meta: countNoun(state.shopify.products.length, 'product', 'products') + ' · ' +
            corrected.changes.length +
            (corrected.changes.length === 1 ? ' fix' : ' fixes') + ' applied' },
        { name: 'etsy_fix_list.csv', text: fixList, badge: 'CSV',
          meta: fixListRows + (fixListRows === 1 ? ' fix' : ' fixes') + ', in order' },
        { name: 'stock_reconciled.csv', text: stockFile, badge: 'CSV',
          meta: r.stockRows.length + (r.stockRows.length === 1 ? ' count' : ' counts') + ' settled' },
        { name: 'switchsafe_move_dates.ics', text: ics, badge: 'ICS', mime: 'text/calendar;charset=utf-8',
          meta: '15 Jan + 29 Jan 2027 · reminders 7 days and 1 day before' }
      ]
    };
    // generateKit only ever runs for an unlocked kit, and the
    // success line's claim — "your files are ready below" — is
    // true exactly when these downloads render. Show it here so
    // it returns with a rebuilt kit after clearResults() hid it
    // alongside the withdrawn one (round-8 marathon caveat).
    $('key-success').hidden = false;
    renderDownloads();
  }

  function renderDownloads() {
    var kf = state.kitFiles;
    if (!kf) return;
    $('downloads').hidden = false;
    var wrap = $('dl-rows');
    wrap.innerHTML = '';
    kf.files.forEach(function (f, i) {
      var row = document.createElement('div');
      row.className = 'dl-row';
      row.innerHTML =
        '<div class="dl-file"><span class="badge badge-file">' + f.badge + '</span>' +
        '<div><p class="dl-name">' + esc(f.name) + '</p>' +
        '<p class="dl-meta">' + esc(f.meta) + ' · ' + fmtBytes(new Blob([f.text]).size) + '</p></div></div>';
      var btn = document.createElement('button');
      btn.className = 'btn btn-primary btn-small'; btn.type = 'button'; btn.textContent = 'Download';
      btn.addEventListener('click', function () { download(f.name, f.text, f.mime); });
      row.appendChild(btn);
      wrap.appendChild(row);
      void i;
    });
    // The checklist is a print artefact, not a download.
    var prow = document.createElement('div');
    prow.className = 'dl-row';
    prow.innerHTML =
      '<div class="dl-file"><span class="badge badge-file">PRINT</span>' +
      '<div><p class="dl-name">move_checklist</p>' +
      '<p class="dl-meta">Print it, pin it, tick it off</p></div></div>';
    var pbtn = document.createElement('button');
    pbtn.className = 'btn btn-secondary btn-small'; pbtn.type = 'button'; pbtn.textContent = 'Print checklist';
    pbtn.addEventListener('click', printChecklist);
    prow.appendChild(pbtn);
    wrap.appendChild(prow);

    /* the human-readable diff summary — the import-safety proof */
    var ds = $('diff-summary');
    if (kf.changes.length) {
      ds.textContent = 'The corrected file changes ' + kf.changes.length +
        (kf.changes.length === 1 ? ' cell' : ' cells') +
        ' — listed below. Every other cell is your own file, byte for byte.';
      $('diff-details').hidden = false;
      $('diff-list').innerHTML = kf.changes.map(function (c) {
        return '<li>' + esc(c.description) + '</li>';
      }).join('');
    } else {
      ds.textContent = 'The corrected file changes no cells — every fix in your list is one to make by hand inside Etsy or Shopify (the fix list says which, and why). The corrected file is still a clean, checked copy of your own export.';
      $('diff-details').hidden = true;
    }
    $('recheck-line').textContent =
      'Before showing you these buttons we re-ran the whole check on the corrected file: ' +
      kf.before.issues.length + (kf.before.issues.length === 1 ? ' problem' : ' problems') + ' went in, ' +
      kf.after.issues.length + (kf.after.issues.length === 1 ? ' comes' : ' come') +
      ' back out. What remains needs hands, not files — it’s all in the fix list.';
  }

  $('btn-download-all').addEventListener('click', function () {
    if (!state.kitFiles) return;
    state.kitFiles.files.forEach(function (f, i) {
      setTimeout(function () { download(f.name, f.text, f.mime); }, i * 350);
    });
  });

  $('btn-recheck').addEventListener('click', function () {
    var kf = state.kitFiles;
    if (!kf) return;
    var a = kf.after.stats, b = kf.before.stats;
    $('recheck-line').textContent =
      'Recheck, with your corrected file in place of the old Shopify export: listings that will link ' +
      b.linked + ' → ' + a.linked + '; listings that won’t link ' + b.willBreak + ' → ' + a.willBreak +
      '; stock counts still disagreeing on ' + a.stockDiffListings +
      (a.stockDiffListings === 1 ? ' listing' : ' listings') +
      '. The rest of the road is the fix list and the checklist.';
  });

  /* ---------------- printable checklist ---------------- */
  function printChecklist() {
    var r = state.result;
    if (!r) return;
    var s = r.stats;
    $('checklist-summary').textContent =
      s.linked + ' of ' + s.etsyListings + (s.etsyListings === 1 ? ' listing' : ' listings') + ' will link · ' +
      (s.fixFirst + s.willBreak) + ' to fix · ' + s.stockDiffListings +
      (s.stockDiffListings === 1 ? ' stock count' : ' stock counts') + ' to settle.';
    /* The fix-it step only exists when there is something to fix
       INSIDE Etsy. A shop with no Etsy-side problems gets the
       honest version — the same truth the kit card tells it
       (DESIGN.md §6) — never instructions to fix problems it
       doesn't have. A shop with problems keeps every step word
       for word. The gate is the issue TYPE, not whether the issue
       merely names an Etsy listing: a SKU that exists only on
       Etsy carries an etsyIndex, but its fix happens on Shopify,
       and sending the seller into Etsy to fix it is wrong
       guidance (round-2 marathon N2a). */
    function fixedInEtsy(i) {
      if (i.etsyIndex == null) return false;
      switch (i.kind) {
        case 'no-sku':
        case 'duplicate-sku':
        case 'variant-structure':
        case 'variation-values':
          return true;
        case 'sku-case-space':
          // Trust Etsy → the kit rewrites the Shopify file.
          // Trust Shopify → the seller edits the Etsy SKU by hand.
          return r.truth === 'shopify';
        case 'sku-different': {
          var l = state.etsy && state.etsy.listings[i.etsyIndex];
          var p = i.handle && state.shopify && state.shopify.byHandle[i.handle];
          if (!l || !p) return true; // cannot tell — never hide real work
          // A lone Shopify variant with no SKU: the kit writes the
          // Etsy SKU into the corrected file, in either trust mode.
          if (p.variants.length === 1 && p.variants[0].skuNorm === '') return false;
          if (r.truth === 'shopify') return true;
          // Trust Etsy: a one-to-one pair is rewritten by the kit;
          // anything wider is a hand rebuild on both sides.
          return !(l.skus.length === 1 && p.variants.length === 1);
        }
        default:
          return false;
      }
    }
    var hasEtsyFixes = r.issues.some(fixedInEtsy);
    var steps = SS.kit.MOVE_STEPS.map(function (step) {
      if (hasEtsyFixes || step.title !== 'Fix the Etsy-side problems by hand') return step;
      return {
        when: step.when,
        title: 'Nothing to fix on the Etsy side',
        body: r.issues.length
          ? 'None of the problems the check found live inside Etsy — they are all on the Shopify side, and the fix list below says which and why. There is nothing to change by hand in Etsy.'
          : 'The check found nothing to fix: every listing carries its SKU, no SKU is used twice, and every listing is built the same way as its Shopify twin. Your fix list is empty — move on to the next step.'
      };
    });
    $('checklist-steps').innerHTML = steps.map(function (step) {
      return '<tr><td>' + esc(step.when) + '</td><td><strong>' + esc(step.title) +
        '</strong><br>' + esc(step.body) + '</td><td><span class="cbx"></span></td></tr>';
    }).join('');
    $('checklist-fixes').innerHTML = r.issues.length
      ? r.issues.map(function (i) {
          return '<tr><td>' + esc(i.label) + '</td><td>' + esc(i.title) + '</td><td>' +
            esc(i.skuEtsy || i.skuShopify || '—') + '</td><td>' + esc(i.fix) +
            '</td><td><span class="cbx"></span></td></tr>';
        }).join('')
      : '<tr><td colspan="5">Nothing to fix. Every listing matched.</td></tr>';
    $('checklist-date').textContent = 'Checked ' + new Date().toLocaleDateString('en-GB', {
      day: 'numeric', month: 'long', year: 'numeric'
    }) + '.';
    var cl = $('checklist');
    cl.classList.add('is-ready');
    cl.setAttribute('aria-hidden', 'false');
    var done = function () {
      cl.classList.remove('is-ready');
      cl.setAttribute('aria-hidden', 'true');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    setTimeout(function () { window.print(); }, 50);
    setTimeout(done, 60000); // safety: never leave the print section on screen
  }

  /* ---------------- key entry ---------------- */
  function unlock(source) {
    state.unlocked = true;
    $('key-form').hidden = true;
    $('key-success').hidden = false;
    generateKit();
    void source;
  }
  function keyError(message) {
    var form = $('key-form');
    form.classList.add('has-error');
    var e = $('key-error');
    e.textContent = message; e.hidden = false;
  }
  $('key-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var form = $('key-form');
    form.classList.remove('has-error');
    $('key-error').hidden = true;
    var key = $('kit-key').value;
    SS.license.verify(key).then(function (res) {
      if (res.status === 'valid') {
        SS.license.remember(key);
        unlock(res.source);
      } else if (res.status === 'unconfigured') {
        keyError(res.reason);
      } else if (res.status === 'error') {
        keyError(res.reason);
      } else if (key.trim() === '') {
        // An empty field is not a wrong key, and "doesn't match"
        // sends the seller hunting for a typo in a key they never
        // typed. verify() already returns the honest prompt for
        // this case — show it (round-7 marathon R7-3).
        keyError(res.reason || 'Type your key in the box first, then try again.');
      } else {
        keyError('That key doesn’t match — check for a missing character and try again.');
      }
    });
  });

  /* ---------------- the worked example ---------------- */
  function loadExample() {
    state.mode = 'example';
    state.slotKind.etsy = 'example';
    state.slotKind.shopify = 'example';
    state.etsyText = SS.example.etsyCSV;
    state.shopifyText = SS.example.shopifyCSV;
    state.etsy = SS.schemas.parseEtsy(state.etsyText);
    state.shopify = SS.schemas.parseShopify(state.shopifyText);
    state.confirmedPairs = []; state.dismissedPairs = [];
    runEngine();
    renderResults();
    if (state.unlocked) generateKit();
    refreshCheckButton();
  }

  /* ---------------- init ---------------- */
  loadExample();
  // A key arriving in the receipt link (#k=…) or remembered from
  // earlier in this same tab unlocks quietly — the check stays
  // free either way.
  var incomingKey = SS.license.keyFromHash() || SS.license.recalled();
  if (incomingKey) {
    SS.license.verify(incomingKey).then(function (res) {
      if (res.status === 'valid') { SS.license.remember(incomingKey); unlock(res.source); }
    });
  }
})();
