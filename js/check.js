/* ============================================================
   SwitchSafe — check.js
   The checking engine. Pure functions over the two parsed
   exports: no DOM, no network, so the same code runs in the
   browser and in the Node test suite.

   What it checks (the rival runs six checks and throws the
   stock counts away; this is the deeper list):
     · listings with no SKU · SKUs on Etsy with no Shopify match
     · SKUs on Shopify with no Etsy match · SKUs that differ only
       by case or spaces · a SKU used twice · simple-vs-variant
       structure mismatches · variation VALUES that don't line up
       (not just "has variations: yes/no") · stock counts that
       disagree · prices that disagree · Shopify variants with
       no SKU · title-only probable matches, which only count
       once the seller confirms them with their own eyes.

   Every Etsy listing leaves with a verdict:
     safe — will link · fix — fix first · break — will not link.
   ============================================================ */
(function (root) {
  'use strict';

  var SS = root.SS = root.SS || {};
  var schemas = SS.schemas;
  if (!schemas && typeof require !== 'undefined') { schemas = require('./schemas.js'); }
  var norm = schemas.norm;

  var LABELS = {
    'no-sku': 'SKU missing',
    'no-match-etsy': 'No match',
    'no-match-shopify': 'No match',
    'sku-case-space': 'SKUs don’t match',
    'sku-different': 'SKUs don’t match',
    'duplicate-sku': 'SKU used twice',
    'variant-structure': 'Simple here, variants there',
    'variation-values': 'Variations don’t line up',
    'stock-diff': 'Stock counts disagree',
    'price-diff': 'Prices differ',
    'stock-unchecked': 'Stock not checked',
    'price-unchecked': 'Price not checked',
    'title-missing': 'No title',
    'shopify-no-sku': 'SKU missing',
    'title-only': 'Title-only match — check this one'
  };

  function money(v, currency) {
    if (v == null) return '—';
    var sym = { USD: '$', GBP: '£', EUR: '€', AUD: '$', CAD: '$' }[currency] || (currency ? currency + ' ' : '');
    return sym + Number(v).toFixed(2);
  }

  /* The same text in two Unicode normalisation forms — "Café"
     with a precomposed é (U+00E9) vs "Café" with e + a combining
     accent (U+0301), the two shapes different export tools
     produce — is the same text. Used wherever a raw comparison
     decides whether two spellings differ at all (round-5 R5-3).
     Invisible format characters are stripped for the same
     reason: a zero-width mark inside one side's SKU is not a
     spelling difference, and without the strip the matched pair
     below would be told its SKUs "differ" when the only
     difference is one nobody can see (round-6 marathon R6-3). */
  function sameText(a, b) {
    return schemas.stripInvisibles(a).normalize('NFC') ===
      schemas.stripInvisibles(b).normalize('NFC');
  }

  function titleTokens(title) {
    var stop = { the: 1, a: 1, an: 1, and: 1, with: 1, of: 1, for: 1, in: 1 };
    var set = {};
    // NFC first, for the same reason as sameText above: without
    // it, the decomposed form tokenised as "cafe" (a combining
    // mark is not a letter, so it was stripped) while the
    // precomposed form tokenised as "café", and the two forms of
    // one title could never pair (round-5 marathon R5-3).
    var raw = String(title || '').normalize('NFC');
    // Letters and numbers in ANY script count as words — a title in
    // Japanese or Arabic tokenises just as a Latin one does.
    raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ')
      .forEach(function (t) { if (t && !stop[t]) set[t] = 1; });
    if (!Object.keys(set).length) {
      // No words at all — an emoji-and-punctuation title, or nothing
      // but stop words. The title still has an identity: itself,
      // lightly normalised. Without this, two byte-identical titles
      // like "🎁✨ !!!" scored 0 and could never be offered as a
      // pair. The marker prefix can never collide with a real word
      // token, which consists of letters/digits only.
      var flat = raw.trim().toLowerCase().replace(/\s+/g, ' ');
      if (flat) set['\u0001' + flat] = 1;
    }
    return set;
  }

  function scoreTokenSets(A, B) {
    var ka = Object.keys(A), kb = Object.keys(B);
    if (!ka.length || !kb.length) return 0;
    var inter = 0;
    ka.forEach(function (t) { if (B[t]) inter++; });
    var union = ka.length + kb.length - inter;
    var j = inter / union;
    if (inter === Math.min(ka.length, kb.length)) j = Math.max(j, 0.92); // one contains the other
    return j;
  }

  function titleScore(a, b) {
    return scoreTokenSets(titleTokens(a), titleTokens(b));
  }

  function runCheck(etsy, shopify, opts) {
    opts = opts || {};
    var truth = opts.truth === 'shopify' ? 'shopify' : 'etsy';
    var confirmed = {};  // "etsyIdx|handle" -> true
    var dismissed = {};
    (opts.confirmedPairs || []).forEach(function (p) { confirmed[p.etsy + '|' + p.handle] = true; });
    (opts.dismissedPairs || []).forEach(function (p) { dismissed[p.etsy + '|' + p.handle] = true; });

    var issues = [];
    var fixes = [];
    var notes = [];
    var stockRows = [];

    function addIssue(kind, severity, data) {
      var issue = {
        kind: kind,
        severity: severity,
        label: LABELS[kind] || kind,
        etsyIndex: data.etsyIndex != null ? data.etsyIndex : null,
        handle: data.handle || null,
        title: data.title || '',
        skuEtsy: data.skuEtsy || '',
        skuShopify: data.skuShopify || '',
        found: data.found || '',
        fix: data.fix || ''
      };
      issues.push(issue);
      return issue;
    }

    /* --- indexes --- */
    var etsySkuListings = {}; // norm -> [listingIndex] — distinct listings only:
    // a SKU repeated inside ONE listing's own comma-joined cell is
    // still one listing carrying that SKU, never a "used twice"
    // collision with itself (round-2 marathon N1).
    etsy.listings.forEach(function (l) {
      var seenInListing = {};
      l.skuNorms.forEach(function (n) {
        if (seenInListing[n]) return;
        seenInListing[n] = 1;
        (etsySkuListings[n] = etsySkuListings[n] || []).push(l.index);
      });
    });
    var etsyAllNorms = {};
    Object.keys(etsySkuListings).forEach(function (n) { etsyAllNorms[n] = 1; });

    /* A normalised SKU carried by more than one distinct Etsy
       listing is CONTESTED: two products claim it at once. No
       automatic fix may ever be queued for such a SKU, in either
       direction — rewriting the shared Shopify cell with one
       claimant's spelling just moves the problem onto the other
       listing (round-3 marathon R3-2). The duplicate itself is a
       hand fix; the issue rows say so. */
    function skuContested(n) {
      return (etsySkuListings[n] || []).length > 1;
    }

    // Products claimed by a clean SKU match to some listing.
    var claimedBySku = {}; // handle -> listingIndex (first claimant)

    /* --- probable matches by title (for listings nothing else claims) ---
       Scoring every listing against every product is O(listings ×
       products) string work and froze the tab on big unmatched shops
       (2,000 listings ≈ 33s). Products are indexed by title word
       once, up front: a product can only reach the 0.5 threshold if
       it shares enough words with the listing (3·shared ≥ the two
       word counts added together) or one title's words contain the
       other's — so shared-word counts, gathered from the index,
       decide exactly which few products get scored. Same winners,
       same tie-breaks, a fraction of the time. */
    var productTokens = shopify.products.map(function (p) {
      return titleTokens(p.title || p.handle);
    });
    var productTokenCounts = productTokens.map(function (set) { return Object.keys(set).length; });
    var tokenIndex = {}; // word -> [productIndex]
    productTokens.forEach(function (set, pi) {
      Object.keys(set).forEach(function (t) {
        (tokenIndex[t] = tokenIndex[t] || []).push(pi);
      });
    });
    var sharedCounts = typeof Int32Array !== 'undefined'
      ? new Int32Array(shopify.products.length) : null;

    /* Exact twins. A product whose title has exactly the
       listing's token set scores exactly 1 — the most any product
       can score. Products are indexed by token-set signature so
       a listing's twins are known without scoring anyone; the
       signature answers with EVERY product carrying it, in file
       order. An earlier form of this index kept only the lowest
       product index per signature and made the twin a listing's
       ONLY candidate — which starved identical-title shops:
       three Etsy listings titled "Ceramic vase blue" against two
       Shopify products of that title paired only one listing,
       because the second product was never offered to anyone and
       a listing that lost the single twin had no fallback
       (round-11 marathon R11-2). Twins now stand first among a
       listing's candidates — all of them — and the scored field
       behind them stays as fallback for the claim settlement.
       The signature lookup still does the N3 work: a shop of
       numbered near-identical titles ("Handmade ceramic bowl
       design 1…2000") is answered from the index, not by
       scoring every product against every listing (round-2
       marathon N3: 10–13 s before the index existed). */
    function tokenSignature(set) {
      return JSON.stringify(Object.keys(set).sort());
    }
    var sigAll = {}; // signature -> [productIndex, ...] in file order
    productTokens.forEach(function (set, pi) {
      var sig = tokenSignature(set);
      (sigAll[sig] = sigAll[sig] || []).push(pi);
    });

    /* Probable pairing runs in two passes (round-9 marathon
       R9-2). Pass one collects, for each unmatched listing, its
       candidate products — best first, capped at 32; a listing
       whose title exactly twins a product's carries every twin
       first (score 1, from the signature index), with the rest
       of its scored field behind them as fallback (round-11
       marathon R11-2 — twins used to be its ONLY candidates,
       which under-paired identical-title shops). Pass two
       settles the claims: strongest claim first (ties: the
       earlier listing, then the earlier product), one product
       pairs with at most ONE listing, and a listing whose best
       product was claimed by a stronger claim falls back to its
       next candidate.

       The old scan handed every listing its own best product
       with no exclusivity, and reused guesses did real damage
       at scale: 10,000 "Bulk listing N" listings against a
       10-product Shopify file paired all 9,990 unmatched
       listings to the SAME product at score 0.5 — the shared
       words were just "bulk" and "listing" — and every one of
       those listings was downgraded from Will break to Fix
       first on the strength of that one recycled guess. So a
       listing that DOES carry SKUs (its SKU provably has no
       Shopify match) now faces a higher bar before a title
       guess may soften its verdict: the titles must score at
       least 0.6, or share a distinctive word — one that names
       exactly one product in the whole Shopify file — at 0.5
       or better. A listing with no SKU has nothing else to go
       on, so its bar stays at 0.5, unchanged. */
    var MAX_CANDIDATES = 32;
    var candidatesByListing = {}; // listingIndex -> [{pi, score}] best first
    var twinsByListing = {}; // listingIndex -> [productIndex] exact title twins, file order
    etsy.listings.forEach(function (l) {
      var hasAnyMatch = l.skuNorms.some(function (n) { return shopify.skuIndex[n]; });
      if (hasAnyMatch) return;
      var lt = titleTokens(l.title);
      var ltCount = Object.keys(lt).length;
      if (!ltCount || !shopify.products.length) return;
      var cands = [];
      // Every product whose title exactly twins this listing's,
      // from the signature index (R11-2, above). They enter the
      // list at score 1 after the scan, so the sort below puts
      // them first; the scan itself skips them — the index has
      // already scored them perfectly.
      var twinPis = sigAll[tokenSignature(lt)] || [];
      var isTwin = {};
      twinPis.forEach(function (pi) { isTwin[pi] = 1; });
      var touched = [];
      var seen = sharedCounts ? null : {};
      // Products this listing shares a DISTINCTIVE word with:
      // a word whose posting list names exactly one product.
      // Distinctive candidates sort first when the list is
      // capped: a shared word that names one product in the
      // whole file is the strongest evidence a candidate can
      // carry, and a plain product-index cut could truncate
      // exactly that candidate away (a numbered shop's own
      // numbered twin sits behind a hundred generic sharers).
      var distinctHit = {};
      Object.keys(lt).forEach(function (t) {
        var posting = tokenIndex[t] || [];
        if (posting.length === 1) distinctHit[posting[0]] = 1;
        for (var q = 0; q < posting.length; q++) {
          var pi2 = posting[q];
          if (sharedCounts) {
            if (sharedCounts[pi2] === 0) touched.push(pi2);
            sharedCounts[pi2]++;
          } else {
            if (!seen[pi2]) { seen[pi2] = 0; touched.push(pi2); }
            seen[pi2]++;
          }
        }
      });
      touched.sort(function (a, b) { return a - b; }).forEach(function (pi) {
        if (isTwin[pi]) return; // added below, at its exact score of 1
        var shared = sharedCounts ? sharedCounts[pi] : seen[pi];
        var pCount = productTokenCounts[pi];
        // Exact reachability of the 0.5 bar — see the note above.
        if (!(shared * 3 >= ltCount + pCount || shared === Math.min(ltCount, pCount))) return;
        var p = shopify.products[pi];
        if (claimedBySku[p.handle] != null && claimedBySku[p.handle] !== l.index) return;
        // The score, arithmetically: the index's shared-word
        // count IS the token sets' intersection size, so this is
        // scoreTokenSets(lt, productTokens[pi]) without rebuilding
        // the sets for every candidate — same value, O(1).
        var s = shared / (ltCount + pCount - shared);
        if (shared === Math.min(ltCount, pCount)) s = Math.max(s, 0.92);
        if (s < 0.5) return;
        // The R9-2 bar: a SKU-bearing listing's SKU has already
        // failed to match, so a generic word overlap (0.5) is
        // not enough to soften its verdict — the titles must
        // clear 0.6, or share a distinctive word (above).
        if (l.skus.length > 0 && s < 0.6 && !distinctHit[pi]) return;
        cands.push({ pi: pi, score: s, d: distinctHit[pi] ? 1 : 0 });
      });
      if (sharedCounts) touched.forEach(function (pi) { sharedCounts[pi] = 0; });
      // The twins, at their exact score — 1 is the most any
      // product can score. They are NOT folded into the capped
      // candidate list any more: they settle separately, first,
      // in the pass below. Folding them in starved exactly the
      // shops that needed them most — with 500 listings and 500
      // products all carrying one identical title, the
      // 32-candidate cap truncated every listing's twin list to
      // the same first 32 products, so only 32 listings paired
      // while 468 identical products sat unclaimed (round-12
      // marathon, C7 observation). The scanned field keeps what
      // is left of the cap after the twins — the same combined
      // budget the capped list always enforced — and stays as
      // fallback for a listing whose twins are all claimed.
      var keptTwins = [];
      twinPis.forEach(function (pi) {
        var p = shopify.products[pi];
        if (claimedBySku[p.handle] != null && claimedBySku[p.handle] !== l.index) return;
        keptTwins.push(pi);
      });
      if (keptTwins.length) twinsByListing[l.index] = keptTwins;
      cands.sort(function (a, b) {
        return (b.score - a.score) || (b.d - a.d) || (a.pi - b.pi);
      });
      var scanCap = Math.max(0, MAX_CANDIDATES - keptTwins.length);
      if (cands.length > scanCap) cands.length = scanCap;
      if (cands.length) candidatesByListing[l.index] = cands;
    });

    /* Pass two — settle the claims. Strongest first; a product
       pairs with at most one listing (its highest-scoring
       claimant; ties go to the earlier listing), and a listing
       that loses its best product falls back to its next
       candidate instead of keeping a product another listing
       claimed more strongly. */
    var claims = [];
    Object.keys(candidatesByListing).forEach(function (idx) {
      candidatesByListing[idx].forEach(function (c) {
        claims.push({ etsy: +idx, pi: c.pi, score: c.score });
      });
    });
    claims.sort(function (a, b) {
      return (b.score - a.score) || (a.etsy - b.etsy) || (a.pi - b.pi);
    });
    var productClaimed = {}; // productIndex -> listingIndex
    var winningClaim = {};   // listingIndex -> claim
    /* Exact twins settle before the claims below. A twin claim
       scores 1 — strictly more than any scanned candidate can
       reach (the scan tops out at the 0.92 containment bump) —
       so in the global strongest-first order every twin claim
       already precedes every scanned claim, and among twin
       claims the order is listing order, then product order.
       Settling them greedily here — each listing, in order,
       takes the earliest twin product nobody has claimed — is
       exactly that order, and it is what lets identical-title
       shops pair to the last product instead of stopping at
       the candidate cap (round-12 marathon, C7 observation).
       The per-signature cursor keeps it O(1) per listing even
       when thousands of listings share one title. */
    var twinCursor = {}; // token signature -> next untried twin position
    etsy.listings.forEach(function (l) {
      var twins = twinsByListing[l.index];
      if (!twins) return;
      var sig = tokenSignature(titleTokens(l.title));
      var k = twinCursor[sig] || 0;
      while (k < twins.length && productClaimed[twins[k]] != null) k++;
      if (k < twins.length) {
        productClaimed[twins[k]] = l.index;
        winningClaim[l.index] = { etsy: l.index, pi: twins[k], score: 1 };
        k++;
      }
      twinCursor[sig] = k;
    });
    claims.forEach(function (c) {
      if (productClaimed[c.pi] != null || winningClaim[c.etsy]) return;
      productClaimed[c.pi] = c.etsy;
      winningClaim[c.etsy] = c;
    });

    var probable = [];
    var probableByListing = {}; // listingIndex -> probable entry
    etsy.listings.forEach(function (l) {
      var win = winningClaim[l.index];
      if (!win) return;
      var bestProduct = shopify.products[win.pi];
      var key = l.index + '|' + bestProduct.handle;
      var entry = {
        etsy: l.index,
        handle: bestProduct.handle,
        score: Math.round(win.score * 100) / 100,
        etsyTitle: l.title,
        shopifyTitle: bestProduct.title || bestProduct.handle,
        state: confirmed[key] ? 'confirmed' : (dismissed[key] ? 'dismissed' : 'open')
      };
      probable.push(entry);
      probableByListing[l.index] = entry;
    });
    var pairedHandles = {}; // handle -> listingIndex for open/confirmed pairs
    probable.forEach(function (p) {
      if (p.state !== 'dismissed') pairedHandles[p.handle] = p.etsy;
    });

    /* --- per-listing checks --- */
    var listingKinds = {}; // index -> {bad:bool, fix:bool}
    // Listings that HAVE a matched counterpart but whose stock
    // count could not be read on one side, so the comparison
    // never ran: listingIndex -> 'etsy' | 'shopify'. Filled by
    // the stock block below, reported after the loop (R11-1).
    var stockUncompared = {};
    // The price analogue (round-12 marathon R12-3): listings
    // with a matched counterpart whose price could not be
    // compared because the Shopify file carries no price
    // column we recognise. Filled by the price block below,
    // reported after the loop.
    var priceUncompared = {};
    function mark(idx, level) {
      if (idx == null) return;
      var m = listingKinds[idx] = listingKinds[idx] || { bad: false, fix: false };
      if (level === 'bad') m.bad = true; else m.fix = true;
    }

    etsy.listings.forEach(function (l) {
      var pair = probableByListing[l.index];
      var pairProduct = pair && pair.state !== 'dismissed'
        ? shopify.byHandle[pair.handle] : null;
      var pairConfirmed = !!(pair && pair.state === 'confirmed');

      /* no title at all — the row carries a SKU but the TITLE
         cell is empty (or only spaces; the parser trims). It used
         to sail through as Safe whenever its SKU matched, a
         blank-named listing nobody could identify, with nothing
         anywhere saying a title was missing (round-6 marathon
         R6-1). A listing with no title has nothing to match or
         display by, so it is Fix first, with the reason on its
         own row. */
      if (l.title === '') {
        addIssue('title-missing', 'warn', {
          etsyIndex: l.index, title: l.title, skuEtsy: l.skus.join(', '),
          found: 'This listing has no title — the TITLE cell in your Etsy file is empty, so there is nothing to match it or display it by.',
          fix: 'Add a title to this listing in Etsy before you move.'
        });
        mark(l.index, 'fix');
      }

      /* no SKU at all */
      if (l.skus.length === 0) {
        if (pairProduct && pairConfirmed) {
          var onlySku = pairProduct.variants.length === 1 ? pairProduct.variants[0].sku : '';
          addIssue('no-sku', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            skuShopify: onlySku,
            found: 'This Etsy listing has no SKU. You confirmed it is the same product as “' +
              (pairProduct.title || pairProduct.handle) + '” on Shopify.',
            fix: onlySku
              ? 'Add the SKU ' + onlySku + ' to this listing in Etsy — the same SKU it already carries on Shopify.'
              : 'Give this listing the same SKU in Etsy as its matching product carries on Shopify.'
          });
          mark(l.index, 'fix');
        } else if (pairProduct) {
          addIssue('title-only', 'info', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            found: 'This listing has no SKU. A Shopify product with a matching title exists: “' +
              (pairProduct.title || pairProduct.handle) + '”.',
            fix: 'Check it with your own eyes below. If it is the same product, confirm the match and we will tell you exactly what to add.'
          });
          mark(l.index, 'fix');
        } else {
          addIssue('no-sku', 'bad', {
            etsyIndex: l.index, title: l.title,
            found: 'This Etsy listing has no SKU, so no sync app has anything to match it on.',
            fix: 'Give both sides the same SKU. Add it in Etsy, and use the same one when you create the product on Shopify.'
          });
          mark(l.index, 'bad');
        }
      }

      /* per-SKU matching — each distinct SKU counts ONCE per
         listing, however many times the listing's own comma-joined
         cell repeats it: a repeat must not emit the duplicate-SKU
         issue twice, match the same Shopify variant twice, or sum
         its stock twice (round-2 marathon N1). */
      var matchedProducts = {}; // handle -> product
      var matchedVariants = []; // {variant, etsySku}
      var seenSkuNorms = {};
      l.skus.forEach(function (rawSku, i) {
        var n = l.skuNorms[i];
        if (seenSkuNorms[n]) return;
        seenSkuNorms[n] = 1;
        var refs = shopify.skuIndex[n];
        // duplicates, either side
        var dupEtsy = (etsySkuListings[n] || []).length > 1;
        var dupShop = refs && refs.length > 1;
        if (dupEtsy || dupShop) {
          addIssue('duplicate-sku', 'bad', {
            etsyIndex: l.index, title: l.title, skuEtsy: rawSku,
            skuShopify: refs ? refs[0].variant.sku : '',
            handle: refs ? refs[0].product.handle : null,
            found: 'The SKU ' + rawSku + ' is used ' +
              (dupEtsy ? 'on more than one Etsy listing' : 'on more than one Shopify variant') +
              '. Apps match on SKU, so this one points at two products at once.',
            fix: 'Give each product its own SKU, on both sides, before you switch.'
          });
          mark(l.index, 'bad');
        }
        if (refs) {
          refs.forEach(function (ref) {
            matchedProducts[ref.product.handle] = ref.product;
            claimedBySku[ref.product.handle] = l.index;
            matchedVariants.push({ variant: ref.variant, etsySku: rawSku });
          });
          var v0 = refs[0].variant;
          if (!sameText(v0.sku, rawSku)) {
            // differs only by case or spaces (norms are equal by construction);
            // a difference of Unicode form alone is no difference at all
            var contested = skuContested(n);
            if (truth === 'etsy' && !contested) {
              fixes.push({
                type: 'sku', recordIndex: v0.recordIndex, span: v0.skuSpan,
                from: v0.sku, to: rawSku, handle: v0.product.handle, field: 'SKU'
              });
            }
            addIssue('sku-case-space', 'warn', {
              etsyIndex: l.index, handle: v0.product.handle, title: l.title,
              skuEtsy: rawSku, skuShopify: v0.sku,
              found: 'The same product carries SKU “' + rawSku + '” on Etsy and “' + v0.sku +
                '” on Shopify — they differ only by case or spaces, and some apps treat those as different products.',
              fix: contested
                ? 'Two Etsy listings share this SKU, so the kit won’t rewrite either spelling for you. Settle the duplication first (see the “SKU used twice” line), then make the two spellings match by hand.'
                : truth === 'etsy'
                  ? 'The kit rewrites the Shopify SKU to ' + rawSku + ', exactly as Etsy has it.'
                  : 'Change the Etsy SKU to ' + v0.sku + ', exactly as Shopify has it. The kit’s fix list carries this line.'
            });
            mark(l.index, 'fix');
          }
        } else if (!pairProduct) {
          addIssue('no-match-etsy', 'bad', {
            etsyIndex: l.index, title: l.title, skuEtsy: rawSku,
            found: 'SKU ' + rawSku + ' is on Etsy but no Shopify variant carries it. Its stock will not link.',
            fix: 'Create the product on Shopify with this exact SKU — or, if you are leaving it behind, leave it on purpose, not by accident.'
          });
          mark(l.index, 'bad');
        }
      });

      /* confirmed pair whose SKUs simply differ */
      if (pairProduct && pairConfirmed && l.skus.length > 0 &&
          !l.skuNorms.some(function (n) { return shopify.skuIndex[n]; })) {
        var pv = pairProduct.variants;
        var singlePair = l.skus.length === 1 && pv.length === 1;
        if (singlePair && pv[0].skuNorm !== '') {
          var pairContested = skuContested(l.skuNorms[0]);
          if (truth === 'etsy' && !pairContested) {
            fixes.push({
              type: 'sku', recordIndex: pv[0].recordIndex, span: pv[0].skuSpan,
              from: pv[0].sku, to: l.skus[0], handle: pairProduct.handle, field: 'SKU'
            });
          }
          addIssue('sku-different', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            skuEtsy: l.skus[0], skuShopify: pv[0].sku,
            found: 'You confirmed these are the same product, but the SKUs differ: Etsy says ' +
              l.skus[0] + ', Shopify says ' + pv[0].sku + '.',
            fix: pairContested
              ? 'The kit won’t rewrite this one: another Etsy listing uses the same SKU, so settle that duplication first — then set both sides to the same SKU by hand.'
              : truth === 'etsy'
                ? 'The kit rewrites the Shopify SKU to ' + l.skus[0] + '.'
                : 'Change the Etsy SKU to ' + pv[0].sku + '. The kit’s fix list carries this line.'
          });
          mark(l.index, 'fix');
        } else {
          addIssue('sku-different', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            skuEtsy: l.skus.join(', '),
            skuShopify: pv.map(function (v) { return v.sku || '— none —'; }).join(', '),
            found: 'You confirmed these are the same product, but none of their SKUs match (' +
              l.skus.join(', ') + ' on Etsy; ' +
              pv.map(function (v) { return v.sku || '— none —'; }).join(', ') + ' on Shopify).',
            fix: 'Give matching products the same SKU on both sides. With variants on one side and a single SKU on the other, rebuild the smaller side so the structures match first.'
          });
          mark(l.index, 'fix');
        }
      }

      /* confirmed pair: Shopify variant with no SKU, Etsy has exactly one */
      if (pairProduct && pairConfirmed && l.skus.length === 1) {
        var blanks = pairProduct.variants.filter(function (v) { return v.skuNorm === ''; });
        if (blanks.length === 1 && pairProduct.variants.length === 1) {
          var fillContested = skuContested(l.skuNorms[0]);
          if (!fillContested) {
            fixes.push({
              type: 'sku', recordIndex: blanks[0].recordIndex, span: blanks[0].skuSpan,
              from: '', to: l.skus[0], handle: pairProduct.handle, field: 'SKU'
            });
          }
          addIssue('shopify-no-sku', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            skuEtsy: l.skus[0],
            found: 'The matching Shopify product has no SKU. You confirmed it is this listing.',
            fix: fillContested
              ? 'Give the Shopify variant the SKU ' + l.skus[0] + ' by hand. The kit won’t write it in while two Etsy listings share that SKU — settle the duplication first.'
              : 'The kit writes your Etsy SKU (' + l.skus[0] + ') into the corrected Shopify file for you.'
          });
          mark(l.index, 'fix');
        }
      }

      /* a probable pair the seller has not confirmed yet gets its
         own row — the title-only story — unless the listing was
         already claimed by the no-SKU branch above */
      var hasSkuMatch = Object.keys(matchedProducts).length > 0;
      if (pairProduct && pair.state === 'open' && !hasSkuMatch && l.skus.length > 0) {
        addIssue('title-only', 'info', {
          etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
          skuEtsy: l.skus.join(', '),
          skuShopify: pairProduct.variants.map(function (v) { return v.sku || '— none —'; }).join(', '),
          found: 'These two look like the same product — the titles match — but the SKUs don’t prove it: Etsy has ' +
            l.skus.join(', ') + '; Shopify has ' +
            pairProduct.variants.map(function (v) { return v.sku || 'no SKU'; }).join(', ') + '.',
          fix: 'Check it with your own eyes below. If it is the same product, confirm the match and we will name the exact fix.'
        });
        mark(l.index, 'fix');
      }

      /* structure + variation values, for every associated product.
         A title pair only counts here once the seller confirmed it —
         we don't declare breakage on a guess. */
      var associated = Object.keys(matchedProducts).map(function (h) { return matchedProducts[h]; });
      if (pairProduct && pairConfirmed && associated.indexOf(pairProduct) === -1) associated.push(pairProduct);
      var structureMismatch = false;
      associated.forEach(function (p) {
        if (l.hasVariations !== p.hasOptions) {
          structureMismatch = true;
          addIssue('variant-structure', 'bad', {
            etsyIndex: l.index, handle: p.handle, title: l.title,
            // The SKUs exist, so the issue carries them — a fix-list
            // row that prints blanks for SKUs the seller can see in
            // their own files looks like the tool lost them
            // (round-5 marathon R5-4).
            skuEtsy: l.skus.join(', '),
            skuShopify: p.variants.map(function (v) { return v.sku || '— none —'; }).join(', '),
            found: l.hasVariations
              ? 'This is one listing with variations on Etsy, but a single product with no options on Shopify (“' + (p.title || p.handle) + '”).'
              : 'This is a single product on Etsy, but on Shopify (“' + (p.title || p.handle) + '”) it is built with variants. This is the mismatch one seller described in a LitCommerce review — around 400 of their listings would not link because of it.',
            fix: 'Rebuild it the same way on both sides — variations in both shops, or a single product in both — before you switch.'
          });
          mark(l.index, 'bad');
        } else if (l.hasVariations && p.hasOptions) {
          var shopSet = p.optionValueSet;
          var onlyEtsy = l.variationValues.filter(function (v) { return !shopSet[norm(v)]; });
          var onlyShop = Object.keys(shopSet).filter(function (n2) {
            return l.variationValueNorms.indexOf(n2) === -1;
          }).map(function (n2) { return shopSet[n2]; });
          if (onlyEtsy.length || onlyShop.length) {
            addIssue('variation-values', 'bad', {
              etsyIndex: l.index, handle: p.handle, title: l.title,
              skuEtsy: l.skus.join(', '),
              skuShopify: p.variants.map(function (v) { return v.sku || '— none —'; }).join(', '),
              found: 'The variations themselves don’t line up. ' +
                (onlyEtsy.length ? 'On Etsy only: ' + onlyEtsy.join(', ') + '. ' : '') +
                (onlyShop.length ? 'On Shopify only: ' + onlyShop.join(', ') + '.' : ''),
              fix: 'Add the missing variation on the side that lacks it (with its own SKU), or remove the spare one — the two lists must be identical before you link.'
            });
            mark(l.index, 'bad');
          }
        }
      });

      /* stock comparison — skipped when the structures disagree:
         until a listing is built the same way on both sides, its
         counts are not honestly comparable. */
      if (shopify.hasQtyColumn && !structureMismatch) {
        if (matchedVariants.length === 1 && Object.keys(seenSkuNorms).length === 1 &&
            matchedVariants[0].variant.product.variants.length === 1) {
          var mv = matchedVariants[0];
          if (l.quantity == null || mv.variant.qty == null) {
            // A count on one side is not a plain whole number —
            // the comparison cannot run. Noted for the honesty
            // pass after the loop (R11-1): this listing must not
            // walk away Safe on a stock check that never ran.
            stockUncompared[l.index] = l.quantity == null ? 'etsy' : 'shopify';
          }
          if (l.quantity != null && mv.variant.qty != null) {
            var agreed1 = truth === 'etsy' ? l.quantity : mv.variant.qty;
            stockRows.push({
              sku: l.skus[0], title: l.title, etsyQty: l.quantity,
              shopifyQty: mv.variant.qty, agreed: agreed1, basis: 'Single product'
            });
            if (l.quantity !== mv.variant.qty) {
              if (truth === 'etsy') {
                fixes.push({
                  type: 'qty', recordIndex: mv.variant.recordIndex, span: mv.variant.qtySpan,
                  from: String(mv.variant.qty), to: String(l.quantity),
                  handle: mv.variant.product.handle, field: 'Stock count'
                });
              }
              addIssue('stock-diff', 'warn', {
                etsyIndex: l.index, handle: mv.variant.product.handle, title: l.title,
                skuEtsy: l.skus[0], skuShopify: mv.variant.sku,
                found: 'Etsy says ' + l.quantity + ' in stock. Shopify says ' + mv.variant.qty + '. One of them is wrong.',
                fix: 'Count what is actually on the shelf. The kit’s reconciliation file puts both counts side by side and carries the ' +
                  (truth === 'etsy' ? 'Etsy' : 'Shopify') + ' count into the corrected file.'
              });
              mark(l.index, 'fix');
            }
          }
        } else if (matchedVariants.length >= 1) {
          var sum = 0, allQty = true;
          matchedVariants.forEach(function (m2) {
            if (m2.variant.qty == null) allQty = false; else sum += m2.variant.qty;
          });
          if (l.quantity == null || !allQty) {
            // Same honesty note as the single-variant branch:
            // a count somewhere in this comparison is not a
            // plain whole number, so no total was ever compared.
            stockUncompared[l.index] = l.quantity == null ? 'etsy' : 'shopify';
          }
          if (l.quantity != null && allQty) {
            stockRows.push({
              sku: l.skus.join(', '), title: l.title, etsyQty: l.quantity,
              shopifyQty: sum, agreed: truth === 'etsy' ? l.quantity : sum,
              basis: 'Listing total across ' + matchedVariants.length + ' variations'
            });
            if (l.quantity !== sum) {
              addIssue('stock-diff', 'warn', {
                etsyIndex: l.index, title: l.title, skuEtsy: l.skus.join(', '),
                found: 'Etsy gives one total for this listing: ' + l.quantity +
                  '. Its matched Shopify variants add up to ' + sum + '.',
                fix: 'Etsy only stores a single total for a variation listing, so settle the count variation by variation in the reconciliation file — a single total can’t be split automatically.'
              });
              mark(l.index, 'fix');
            }
          }
        }
      }

      /* price comparison */
      if (l.price != null && matchedVariants.length) {
        if (shopify.hasPriceColumn === false) {
          // No price column on the Shopify side: every variant
          // price parsed to null and the comparison below can
          // never run. Noted for the honesty pass after the
          // loop (R12-3) — this listing must not walk away Safe
          // on a price check that never ran.
          priceUncompared[l.index] = 1;
        }
        var prices = matchedVariants.map(function (m3) { return m3.variant.price; })
          .filter(function (x) { return x != null; });
        if (prices.length && prices.every(function (x) { return Math.abs(x - l.price) > 0.005; })) {
          // Shopify's figures are labelled with the Shopify file's own
          // currency when it carries one — never with Etsy's. A plain
          // export names no currency, so its prices print bare.
          var range = prices.length > 1
            ? money(Math.min.apply(null, prices), shopify.currency) + '–' + money(Math.max.apply(null, prices), shopify.currency)
            : money(prices[0], shopify.currency);
          addIssue('price-diff', 'warn', {
            etsyIndex: l.index, title: l.title, skuEtsy: l.skus[0] || '',
            found: 'Etsy lists this at ' + money(l.price, l.currency) +
              '. Shopify has ' + range + '. A sync app won’t fix a price for you — it will just carry the wrong one.',
            fix: 'Decide the true price and set it on both sides. Prices are never rewritten by the kit; money is yours to set.'
          });
          mark(l.index, 'fix');
        }
      }
    });

    /* --- Shopify-side leftovers --- */
    Object.keys(shopify.skuIndex).forEach(function (n) {
      if (etsyAllNorms[n]) return;
      shopify.skuIndex[n].forEach(function (ref) {
        if (pairedHandles[ref.product.handle] != null) return; // covered by a title pair
        var claimed = claimedBySku[ref.product.handle];
        if (claimed != null) return; // part of a matched product (e.g. a spare variant)
        addIssue('no-match-shopify', 'info', {
          handle: ref.product.handle, title: ref.product.title || ref.product.handle,
          skuShopify: ref.variant.sku,
          found: 'SKU ' + ref.variant.sku + ' is on Shopify but no Etsy listing carries it.',
          fix: 'If it should sell on Etsy too, create the listing there with this exact SKU. If it is Shopify-only on purpose, no action needed.'
        });
      });
    });
    shopify.products.forEach(function (p) {
      p.variants.forEach(function (v) {
        if (v.skuNorm !== '') return;
        if (pairedHandles[p.handle] != null) return; // handled in the pair flow
        /* The fix text may only point at "the matching Etsy
           listing" when one actually exists for this product —
           a SKU-proven claim on the product (a sibling variant
           matched). This branch is also where Shopify-only
           products land, and for them the old text sent the
           seller looking for a match that does not exist
           (round-11 marathon, C5 observation). */
        addIssue('shopify-no-sku', 'warn', {
          handle: p.handle, title: p.title || p.handle,
          found: 'A variant of “' + (p.title || p.handle) + '” has no SKU on Shopify, so nothing can match to it.',
          fix: claimedBySku[p.handle] != null
            ? 'Give it the SKU its matching Etsy listing carries for this variation, so the two sides can match on it too.'
            : 'Give it a SKU — the same one it should carry when it is listed on Etsy — so anything can match to it.'
        });
      });
    });

    if (!shopify.hasQtyColumn) {
      notes.push('Your Shopify export has no stock column — Shopify leaves it out for stores with more than one location — so stock counts could not be compared. Everything else was checked in full.');
    }
    if (shopify.hasPriceColumn === false) {
      // A standard Shopify export always carries Variant Price;
      // a missing one is a renamed or dropped column, not a
      // platform habit (round-12 marathon R12-3). Named here,
      // and the affected listings are surfaced after the loop —
      // the Etsy side has had exactly this honesty since R5-2.
      notes.push('Your Shopify file has no Variant Price column we recognise — it may have been renamed — so prices could not be compared. Re-export the Shopify file without renaming its columns and run the check again to have prices checked in full.');
    }

    /* Two fixes must never land on the same cell of the seller's
       file (the duplicate-SKU case queues exactly that). When a
       cell is claimed twice, the honest answer is no automatic
       fix at all — the issue rows already tell the seller why. */
    var spanClaims = {};
    fixes.forEach(function (f) { if (f.span) spanClaims[f.span.start] = (spanClaims[f.span.start] || 0) + 1; });
    fixes = fixes.filter(function (f) { return !f.span || spanClaims[f.span.start] === 1; });

    /* --- rows damaged around the quotes (round-6 marathon R6-4) ---
       The CSV reader tolerates malformed quoting — stray text
       after a closing quote, a quote that never closes — because
       refusing a whole export over one bent row would be worse.
       But what it tolerates it used to keep to itself: bytes were
       dropped, the tail of a file could be swallowed into one
       cell, and the surviving cells were presented as the file's
       truth. The parsers now hand the warnings through, and the
       result names how many rows in each file look damaged, so
       the seller can re-export if anything below looks off. */
    function quoteDamageNote(fileLabel, parsed) {
      var warnings = parsed && parsed.parseWarnings;
      if (!warnings || !warnings.length) return;
      var damagedRows = {};
      warnings.forEach(function (w) { damagedRows[w.record] = 1; });
      var count = Object.keys(damagedRows).length;
      notes.push(count + (count === 1 ? ' row' : ' rows') + ' in your ' + fileLabel +
        ' file ' + (count === 1 ? 'looks' : 'look') +
        ' damaged around the quotes — ' + (count === 1 ? 'that row' : 'those rows') +
        ' may be read wrongly; re-export the file if anything looks off.');
    }
    quoteDamageNote('Etsy', etsy);
    quoteDamageNote('Shopify', shopify);

    /* --- rows with data but no identity (round-8 marathon R8-1) ---
       A row in the Etsy file can carry real data — a description,
       a price, a quantity — yet have no title and no SKU, so
       there is nothing to match it by or display it under. The
       parser counts such rows instead of dropping them, and the
       count is named here: without this note the seller would
       get an all-clear over a file the check only partly read. */
    if (etsy.uncheckableRows) {
      var ghostCount = etsy.uncheckableRows;
      notes.push(ghostCount + (ghostCount === 1 ? ' row' : ' rows') + ' in your Etsy file ' +
        (ghostCount === 1 ? 'has' : 'have') + ' data but no title and no SKU, so ' +
        (ghostCount === 1 ? 'it' : 'they') + ' could not be checked — add a title or a SKU to ' +
        (ghostCount === 1 ? 'that row' : 'those rows') + ' in Etsy so ' +
        (ghostCount === 1 ? 'it' : 'they') + ' can be matched.');
    }

    /* --- rows with data but no Handle (round-9 marathon R9-1) ---
       The Shopify mirror of the note above. A row in the Shopify
       file can carry a title, a SKU, a quantity and a price yet
       have no Handle, so there is no product to attach it to.
       The parser counts such rows instead of dropping them, and
       the count is named here: without this note the seller
       would get an all-clear over a file the check only partly
       read — the same silent loss R8-1 closed on the Etsy side. */
    if (shopify.uncheckableRows) {
      var ghostCountS = shopify.uncheckableRows;
      notes.push(ghostCountS + (ghostCountS === 1 ? ' row' : ' rows') + ' in your Shopify file ' +
        (ghostCountS === 1 ? 'has' : 'have') + ' data but no Handle, so ' +
        (ghostCountS === 1 ? 'it' : 'they') + ' could not be checked — add the product’s Handle to ' +
        (ghostCountS === 1 ? 'that row' : 'those rows') + ' in Shopify so ' +
        (ghostCountS === 1 ? 'it' : 'they') + ' can be matched.');
    }

    /* --- duplicated column headers (round-8 marathon R8-2) ---
       When a file's header row names the same recognised column
       twice, the parser reads the first and reports the rest
       here. Left unsaid, a whole second column of SKUs or titles
       would vanish and the verdicts would quietly rest on
       whichever column happened to come first. */
    function duplicateHeaderNote(fileLabel, parsed) {
      var warnings = parsed && parsed.headerWarnings;
      if (!warnings || !warnings.length) return;
      warnings.forEach(function (w) {
        notes.push('Your ' + fileLabel + ' file has two columns named “' + w.column +
          '” — only the first was used. If the second holds the real values, rename or remove the extra column and run the check again.');
      });
    }
    duplicateHeaderNote('Etsy', etsy);
    duplicateHeaderNote('Shopify', shopify);

    /* --- header rows repeated mid-file (round-12 marathon R12-2) ---
       The parsers have always skipped a row that repeats the
       file's own header (it is not a listing), but they skipped
       it in silence: a seller who pasted two exports together
       never learned part of the file was set aside. The parsers
       now count such rows, and the count is named here, the same
       way the duplicated-COLUMN honesty above names its case. */
    function repeatedHeaderNote(fileLabel, parsed) {
      var count = parsed && parsed.repeatedHeaderRows;
      if (!count) return;
      notes.push(count + (count === 1 ? ' row' : ' rows') + ' in your ' + fileLabel +
        ' file ' + (count === 1 ? 'repeats' : 'repeat') +
        ' the file’s own header row and ' + (count === 1 ? 'was' : 'were') +
        ' ignored — if you pasted two exports together, check that the rows below come from the right one.');
    }
    repeatedHeaderNote('Etsy', etsy);
    repeatedHeaderNote('Shopify', shopify);

    /* --- rows that fail the file's own shape (round-12 R12-1) ---
       Rows the parsers counted as wrong-shaped — wider than the
       file's header, or (Shopify side) carrying no handle-shaped
       Handle — were set aside rather than turned into listings
       or products. When they predominate the parser refuses the
       file outright; the rest of the time the count is named
       here, so a partly-alien file never reads as fully read. */
    function wrongShapeNote(fileLabel, parsed) {
      var count = parsed && parsed.wrongShapeRows;
      if (!count) return;
      notes.push(count + (count === 1 ? ' row' : ' rows') + ' in your ' + fileLabel +
        ' file ' + (count === 1 ? 'does' : 'do') +
        ' not match this file’s own columns — ' + (count === 1 ? 'it looks' : 'they look') +
        ' like rows from a different export — and ' + (count === 1 ? 'was' : 'were') +
        ' ignored. If rows below look wrong, re-export the file and run the check again.');
    }
    wrongShapeNote('Etsy', etsy);
    wrongShapeNote('Shopify', shopify);

    /* --- comparisons that could not run (round-5 marathon R5-2) ---
       A genuine Etsy download always carries QUANTITY, PRICE and
       CURRENCY_CODE. If one was renamed or dropped before the file
       reached us, every value in it parsed to null and the
       comparison it feeds silently vanished — a listing whose
       only problem lived in that comparison walked away Safe on
       a check that never ran. (The Shopify side's missing stock
       column earns a note above; a missing Etsy column is not a
       platform habit, it is a changed file.) So the result names
       what could not be checked, and no listing is Safe on the
       strength of an unrun comparison: a listing that would
       otherwise be Safe becomes Fix first, with the reason on its
       own row. A missing currency column runs no comparison, so
       it earns the note only — labels, not verdicts. */
    var etsyQtyMissing = etsy.hasQuantityColumn === false;
    var etsyPriceMissing = etsy.hasPriceColumn === false;
    if (etsyQtyMissing) {
      notes.push('Your Etsy file has no QUANTITY column we recognise — it may have been renamed — so stock counts could not be compared. Re-download the Etsy file without renaming its columns and run the check again to have stock checked in full.');
    }
    if (etsyPriceMissing) {
      notes.push('Your Etsy file has no PRICE column we recognise — it may have been renamed — so prices could not be compared. Re-download the Etsy file without renaming its columns and run the check again to have prices checked in full.');
    }
    if (etsy.hasCurrencyColumn === false) {
      notes.push('Your Etsy file has no CURRENCY_CODE column we recognise, so Etsy prices are shown without a currency label.');
    }
    if (etsyQtyMissing || etsyPriceMissing) {
      etsy.listings.forEach(function (l) {
        var m = listingKinds[l.index];
        if (m && (m.bad || m.fix)) return; // already carries a verdict of its own
        if (etsyQtyMissing) {
          addIssue('stock-unchecked', 'warn', {
            etsyIndex: l.index, title: l.title,
            found: 'This listing’s stock count was not checked: your Etsy file has no QUANTITY column we recognise, so there is no Etsy count to set against Shopify’s.',
            fix: 'Re-download your Etsy listings file (Shop Manager → Settings → Options → Download Data) without renaming its columns and run the check again — or compare this listing’s count by hand before you switch.'
          });
          mark(l.index, 'fix');
        }
        if (etsyPriceMissing) {
          addIssue('price-unchecked', 'warn', {
            etsyIndex: l.index, title: l.title,
            found: 'This listing’s price was not checked: your Etsy file has no PRICE column we recognise, so there is no Etsy price to set against Shopify’s.',
            fix: 'Re-download your Etsy listings file (Shop Manager → Settings → Options → Download Data) without renaming its columns and run the check again — or compare this listing’s price by hand before you switch.'
          });
          mark(l.index, 'fix');
        }
      });
    }

    /* --- stock counts that could not be read (round-11 R11-1) ---
       The per-cell analogue of the R5-2 honesty above. A quantity
       cell that does not hold a plain whole number — "1e3",
       "7abc", "5.9", "five", an empty cell — parses to null, and
       the comparison it feeds used to vanish in silence: a listing
       whose SKU matched and whose price agreed walked away Safe
       with its stock never set against the other side's count.
       (Before the parser was made strict, such cells were worse
       still — "1e3" was truncated to 1 and manufactured an
       agreement outright.) So a listing that HAS a matched
       counterpart but whose count could not be read on one side
       is named here, the same way as above: no listing is Safe
       on the strength of an unrun comparison. A listing already
       carrying a verdict of its own keeps it — its rows never
       claimed the stock agreed. */
    Object.keys(stockUncompared).forEach(function (idx) {
      var m = listingKinds[idx];
      if (m && (m.bad || m.fix)) return; // already carries a verdict of its own
      var lu = etsy.listings[idx];
      var side = stockUncompared[idx];
      addIssue('stock-unchecked', 'warn', {
        etsyIndex: lu.index, title: lu.title, skuEtsy: lu.skus.join(', '),
        found: side === 'etsy'
          ? 'This listing’s stock count was not compared: the QUANTITY cell in your Etsy file does not hold a plain whole number we can read, so there is no Etsy count to set against Shopify’s.'
          : 'This listing’s stock count was not compared: the matching Shopify variant’s stock cell does not hold a plain whole number we can read, so there is no Shopify count to set against Etsy’s.',
        fix: side === 'etsy'
          ? 'Make the quantity in Etsy a plain whole number (like 12) and run the check again — or compare this listing’s count by hand before you switch.'
          : 'Make the stock count in Shopify a plain whole number (like 12) and run the check again — or compare this listing’s count by hand before you switch.'
      });
      mark(lu.index, 'fix');
    });

    /* --- prices that could not be compared (round-12 R12-3) ---
       The Shopify mirror of the R5-2 / R11-1 honesty above. A
       renamed Shopify price column ("Cost" for "Variant Price")
       parsed every price to null, the comparison vanished, and
       a listing whose real prices differed walked away Safe.
       A listing that HAS a matched counterpart but whose price
       was never set against the other side's is named here the
       same way: no listing is Safe on the strength of an unrun
       comparison. A listing already carrying a verdict of its
       own keeps it. */
    Object.keys(priceUncompared).forEach(function (idx) {
      var m = listingKinds[idx];
      if (m && (m.bad || m.fix)) return; // already carries a verdict of its own
      var lp = etsy.listings[idx];
      addIssue('price-unchecked', 'warn', {
        etsyIndex: lp.index, title: lp.title, skuEtsy: lp.skus.join(', '),
        found: 'This listing’s price was not compared: your Shopify file has no Variant Price column we recognise, so there is no Shopify price to set against Etsy’s.',
        fix: 'Re-export your Shopify products file (Products → Export → “All products”) without renaming its columns and run the check again — or compare this listing’s price by hand before you switch.'
      });
      mark(lp.index, 'fix');
    });

    /* --- verdicts & stats --- */
    var listings = etsy.listings.map(function (l) {
      var m = listingKinds[l.index] || { bad: false, fix: false };
      return {
        index: l.index, title: l.title,
        verdict: m.bad ? 'break' : (m.fix ? 'fix' : 'safe')
      };
    });
    var sevRank = { bad: 0, warn: 1, info: 2 };
    issues.sort(function (a, b) {
      return (sevRank[a.severity] - sevRank[b.severity]) ||
        ((a.etsyIndex == null ? 9999 : a.etsyIndex) - (b.etsyIndex == null ? 9999 : b.etsyIndex));
    });
    var stockDiffListings = {};
    issues.forEach(function (i) { if (i.kind === 'stock-diff') stockDiffListings[i.etsyIndex] = 1; });

    var stats = {
      etsyListings: etsy.listings.length,
      etsySkus: etsy.listings.reduce(function (a, l) { return a + l.skus.length; }, 0),
      shopifyProducts: shopify.products.length,
      shopifyVariants: shopify.products.reduce(function (a, p) { return a + p.variants.length; }, 0),
      linked: listings.filter(function (x) { return x.verdict === 'safe'; }).length,
      fixFirst: listings.filter(function (x) { return x.verdict === 'fix'; }).length,
      willBreak: listings.filter(function (x) { return x.verdict === 'break'; }).length,
      stockDiffListings: Object.keys(stockDiffListings).length,
      shopifyOnlySkus: issues.filter(function (i) { return i.kind === 'no-match-shopify'; }).length,
      hasQtyColumn: shopify.hasQtyColumn
    };

    return {
      stats: stats,
      issues: issues,
      listings: listings,
      probable: probable,
      stockRows: stockRows,
      fixes: fixes,
      notes: notes,
      truth: truth
    };
  }

  SS.check = { runCheck: runCheck, LABELS: LABELS, titleScore: titleScore, titleTokens: titleTokens };
  if (typeof module !== 'undefined' && module.exports) module.exports = SS.check;
})(typeof window !== 'undefined' ? window : globalThis);
