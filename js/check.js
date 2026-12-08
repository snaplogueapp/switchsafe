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
    'shopify-no-sku': 'SKU missing',
    'title-only': 'Title-only match — check this one'
  };

  function money(v, currency) {
    if (v == null) return '—';
    var sym = { USD: '$', GBP: '£', EUR: '€', AUD: '$', CAD: '$' }[currency] || (currency ? currency + ' ' : '');
    return sym + Number(v).toFixed(2);
  }

  function titleTokens(title) {
    var stop = { the: 1, a: 1, an: 1, and: 1, with: 1, of: 1, for: 1, in: 1 };
    var set = {};
    var raw = String(title || '');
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
    var etsySkuListings = {}; // norm -> [listingIndex]
    etsy.listings.forEach(function (l) {
      l.skuNorms.forEach(function (n) {
        (etsySkuListings[n] = etsySkuListings[n] || []).push(l.index);
      });
    });
    var etsyAllNorms = {};
    Object.keys(etsySkuListings).forEach(function (n) { etsyAllNorms[n] = 1; });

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

    var probable = [];
    var probableByListing = {}; // listingIndex -> probable entry
    etsy.listings.forEach(function (l) {
      var hasAnyMatch = l.skuNorms.some(function (n) { return shopify.skuIndex[n]; });
      if (hasAnyMatch) return;
      var lt = titleTokens(l.title);
      var ltCount = Object.keys(lt).length;
      if (!ltCount || !shopify.products.length) return;
      var touched = [];
      var seen = sharedCounts ? null : {};
      Object.keys(lt).forEach(function (t) {
        var posting = tokenIndex[t] || [];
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
      var best = null;
      touched.sort(function (a, b) { return a - b; }).forEach(function (pi) {
        var shared = sharedCounts ? sharedCounts[pi] : seen[pi];
        var pCount = productTokenCounts[pi];
        // Exact reachability of the 0.5 bar — see the note above.
        if (!(shared * 3 >= ltCount + pCount || shared === Math.min(ltCount, pCount))) return;
        var p = shopify.products[pi];
        if (claimedBySku[p.handle] != null && claimedBySku[p.handle] !== l.index) return;
        var s = scoreTokenSets(lt, productTokens[pi]);
        if (s >= 0.5 && (!best || s > best.score)) best = { product: p, score: s };
      });
      if (sharedCounts) touched.forEach(function (pi) { sharedCounts[pi] = 0; });
      if (best) {
        var key = l.index + '|' + best.product.handle;
        var entry = {
          etsy: l.index,
          handle: best.product.handle,
          score: Math.round(best.score * 100) / 100,
          etsyTitle: l.title,
          shopifyTitle: best.product.title || best.product.handle,
          state: confirmed[key] ? 'confirmed' : (dismissed[key] ? 'dismissed' : 'open')
        };
        probable.push(entry);
        probableByListing[l.index] = entry;
      }
    });
    var pairedHandles = {}; // handle -> listingIndex for open/confirmed pairs
    probable.forEach(function (p) {
      if (p.state !== 'dismissed') pairedHandles[p.handle] = p.etsy;
    });

    /* --- per-listing checks --- */
    var listingKinds = {}; // index -> {bad:bool, fix:bool}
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

      /* per-SKU matching */
      var matchedProducts = {}; // handle -> product
      var matchedVariants = []; // {variant, etsySku}
      l.skus.forEach(function (rawSku, i) {
        var n = l.skuNorms[i];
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
          if (v0.sku !== rawSku) {
            // differs only by case or spaces (norms are equal by construction)
            if (truth === 'etsy') {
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
              fix: truth === 'etsy'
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
          if (truth === 'etsy') {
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
            fix: truth === 'etsy'
              ? 'The kit rewrites the Shopify SKU to ' + l.skus[0] + '.'
              : 'Change the Etsy SKU to ' + pv[0].sku + '. The kit’s fix list carries this line.'
          });
          mark(l.index, 'fix');
        } else {
          addIssue('sku-different', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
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
          fixes.push({
            type: 'sku', recordIndex: blanks[0].recordIndex, span: blanks[0].skuSpan,
            from: '', to: l.skus[0], handle: pairProduct.handle, field: 'SKU'
          });
          addIssue('shopify-no-sku', 'warn', {
            etsyIndex: l.index, handle: pairProduct.handle, title: l.title,
            skuEtsy: l.skus[0],
            found: 'The matching Shopify product has no SKU. You confirmed it is this listing.',
            fix: 'The kit writes your Etsy SKU (' + l.skus[0] + ') into the corrected Shopify file for you.'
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
            found: l.hasVariations
              ? 'This is one listing with variations on Etsy, but a single product with no options on Shopify (“' + (p.title || p.handle) + '”).'
              : 'This is a single product on Etsy, but on Shopify (“' + (p.title || p.handle) + '”) it is built with variants. This is the mismatch that left one seller with around 400 listings that would not link.',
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
        if (matchedVariants.length === 1 && l.skus.length === 1 &&
            matchedVariants[0].variant.product.variants.length === 1) {
          var mv = matchedVariants[0];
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
        addIssue('shopify-no-sku', 'warn', {
          handle: p.handle, title: p.title || p.handle,
          found: 'A variant of “' + (p.title || p.handle) + '” has no SKU on Shopify, so nothing can match to it.',
          fix: 'Give it the same SKU as the matching Etsy listing — or, if you buy the kit and confirm the title match, the kit can write it in for you.'
        });
      });
    });

    if (!shopify.hasQtyColumn) {
      notes.push('Your Shopify export has no stock column — Shopify leaves it out for stores with more than one location — so stock counts could not be compared. Everything else was checked in full.');
    }

    /* Two fixes must never land on the same cell of the seller's
       file (the duplicate-SKU case queues exactly that). When a
       cell is claimed twice, the honest answer is no automatic
       fix at all — the issue rows already tell the seller why. */
    var spanClaims = {};
    fixes.forEach(function (f) { if (f.span) spanClaims[f.span.start] = (spanClaims[f.span.start] || 0) + 1; });
    fixes = fixes.filter(function (f) { return !f.span || spanClaims[f.span.start] === 1; });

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

  SS.check = { runCheck: runCheck, LABELS: LABELS, titleScore: titleScore };
  if (typeof module !== 'undefined' && module.exports) module.exports = SS.check;
})(typeof window !== 'undefined' ? window : globalThis);
