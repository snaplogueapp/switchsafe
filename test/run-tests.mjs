/* SwitchSafe — automated checks.
   Run:  node test/run-tests.mjs     (from the app/ folder)
   Exercises the real engine modules against the planted fixtures:
   the checker must find exactly the planted problems, the kit must
   fix exactly the fixable ones, and the corrected file must leave
   every other cell of the seller's file untouched. */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..');

const csv = require(join(appDir, 'js/csv.js'));
const schemas = require(join(appDir, 'js/schemas.js'));
const check = require(join(appDir, 'js/check.js'));
const kit = require(join(appDir, 'js/kit.js'));
const license = require(join(appDir, 'js/license.js'));

let passed = 0, failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
function sortDeep(x) {
  if (Array.isArray(x)) return x.map(sortDeep);
  if (x && typeof x === 'object') {
    const o = {};
    Object.keys(x).sort().forEach(k => { o[k] = sortDeep(x[k]); });
    return o;
  }
  return x;
}
function eq(a, b, name) { ok(JSON.stringify(sortDeep(a)) === JSON.stringify(sortDeep(b)), name, 'got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b)); }

const etsyText = readFileSync(join(appDir, 'fixtures/etsy-export.csv'), 'utf8');
const shopText = readFileSync(join(appDir, 'fixtures/shopify-export.csv'), 'utf8');
const expected = JSON.parse(readFileSync(join(appDir, 'fixtures/expected.json'), 'utf8'));

console.log('CSV parser');
{
  const p = csv.parse('a,b\r\n"x, y","q""z"\r\n1,2');
  eq(p.records.length, 3, 'parses 3 records');
  eq(p.records[1].cells, ['x, y', 'q"z'], 'quoted fields and escaped quotes survive');
  const spliced = csv.spliceField('a,b\r\n"x, y","q""z"', p.records[1].spans[0], 'new');
  eq(csv.parse(spliced).records[1].cells[0], 'new', 'span splice replaces exactly one cell');
  eq(csv.toCSV([['a', 'b,c'], ['d"e', 'f']]), 'a,"b,c"\r\n"d""e",f\r\n', 'writer quotes only when needed');
}

console.log('Schema parsing');
const etsy = schemas.parseEtsy(etsyText);
const shop = schemas.parseShopify(shopText);
eq(etsy.listings.length, 13, 'Etsy: 13 listings');
eq(shop.products.length, 12, 'Shopify: 12 products');
eq(shop.products.reduce((a, p) => a + p.variants.length, 0), 17, 'Shopify: 17 variants');
eq(etsy.listings[3].skus, ['APR-LIN-NAT', 'APR-LIN-STR'], 'Etsy variation SKUs split from one cell');
eq(shop.hasQtyColumn, true, 'Shopify stock column detected');
{
  let threw = false;
  try { schemas.parseEtsy(shopText); } catch (e) { threw = /Etsy listings file/.test(e.message); }
  ok(threw, 'Shopify file in the Etsy slot is rejected with directions');
}

console.log('The check — planted problems, unconfirmed pairs, trust Etsy');
const r = check.runCheck(etsy, shop, {});
eq(r.stats, expected.stats, 'headline stats match the frozen expectations');
{
  const verdicts = {};
  r.listings.forEach(l => { verdicts[l.title] = l.verdict; });
  eq(verdicts, expected.verdicts, 'per-listing verdicts (Safe / Fix first / Will break)');
  const kinds = {};
  r.issues.forEach(i => { kinds[i.kind] = (kinds[i.kind] || 0) + 1; });
  eq(kinds, expected.issueKinds, 'issue kinds and counts');
  eq(r.issues.length, expected.issueTotal, 'total issue count');
  eq(r.probable.map(p => ({ etsyTitle: p.etsyTitle, handle: p.handle })), expected.probablePairs,
    'probable title pairs found, none auto-applied');
  eq(r.fixes.map(f => ({ type: f.type, handle: f.handle, from: f.from, to: f.to })),
    expected.fixesUnconfirmedTrustEtsy,
    'automatic fixes queued: candle stock + scarf SKU only (duplicate-SKU cells are never auto-fixed)');
}

console.log('The corrected Shopify file');
const corrected = kit.buildCorrectedShopify(shop, r);
eq(corrected.changes.length, 2, 'diff summary lists exactly 2 cell changes');
{
  const before = csv.parse(shopText).records.map(x => x.cells);
  const after = csv.parse(corrected.text).records.map(x => x.cells);
  eq(after.length, before.length, 'row count unchanged');
  let diffs = [];
  before.forEach((row, ri) => row.forEach((cell, ci) => {
    if (cell !== after[ri][ci]) diffs.push([ri, ci, cell, after[ri][ci]]);
  }));
  eq(diffs.length, 2, 'exactly 2 cells differ after re-parsing');
  ok(diffs.some(d => d[2] === 'SCARF-WST-01' && d[3] === 'scarf-wst-01'), 'scarf SKU aligned to Etsy');
  ok(diffs.some(d => d[2] === '9' && d[3] === '14'), 'candle stock set to the Etsy count');
  // Byte preservation: lines for untouched products are identical strings.
  const beforeLines = shopText.split('\r\n');
  const afterLines = corrected.text.split('\r\n');
  eq(afterLines.length, beforeLines.length, 'line count unchanged');
  const changedLines = beforeLines.filter((ln, i) => ln !== afterLines[i]).length;
  eq(changedLines, 2, 'exactly 2 lines changed in the raw file');
}

console.log('Recheck — the kit checks its own work');
{
  const after = kit.validateCorrected(etsy, shop, {}, corrected.text);
  const kinds = {};
  after.issues.forEach(i => { kinds[i.kind] = (kinds[i.kind] || 0) + 1; });
  ok(!kinds['sku-case-space'], 'case/space SKU problem is gone after the fix');
  eq(kinds['stock-diff'], 3, 'candle stock problem is gone (3 remain: hat + the two duplicate totes)');
  eq(after.stats.willBreak, 5, 'listings that need hands-on fixes still show as Will break — no false comfort');
}

console.log('Seller-confirmed title pairs');
{
  const mugPair = [{ etsy: 2, handle: 'ceramic-mug-speckled' }];
  const rm = check.runCheck(etsy, shop, { confirmedPairs: mugPair });
  ok(rm.issues.some(i => i.kind === 'shopify-no-sku' && i.etsyIndex === 2),
    'confirmed mug pair names the missing Shopify SKU');
  ok(rm.fixes.some(f => f.type === 'sku' && f.to === 'MUG-SPK-01' && f.from === ''),
    'kit queues writing the Etsy SKU into the blank Shopify cell');
  const cm = kit.buildCorrectedShopify(shop, rm);
  const reparsed = schemas.parseShopify(cm.text);
  eq(reparsed.byHandle['ceramic-mug-speckled'].variants[0].sku, 'MUG-SPK-01',
    'corrected file actually carries the written-in SKU');

  const wrapPair = [{ etsy: 9, handle: 'gift-wrap-add-on' }];
  const rw = check.runCheck(etsy, shop, { confirmedPairs: wrapPair });
  ok(rw.fixes.some(f => f.from === 'WRAP-O1' && f.to === 'WRAP-01'),
    'trust Etsy: letter-O SKU is rewritten to the Etsy zero SKU');
  const rwShop = check.runCheck(etsy, shop, { confirmedPairs: wrapPair, truth: 'shopify' });
  ok(!rwShop.fixes.some(f => f.to === 'WRAP-01'),
    'trust Shopify: no file rewrite — the fix list carries the instruction instead');

  const planterPair = [{ etsy: 6, handle: 'herb-planter-kit' }];
  const rp = check.runCheck(etsy, shop, { confirmedPairs: planterPair });
  eq(rp.listings[6].verdict, 'break',
    'confirmed planter pair escalates to Will break (variants there, single here)');
  ok(rp.issues.some(i => i.kind === 'variant-structure' && i.etsyIndex === 6),
    'structure mismatch is named once the pair is confirmed');
}

console.log('Kit files');
{
  const fixList = kit.buildFixList(r);
  const fixRows = csv.parse(fixList).records;
  eq(fixRows.length, expected.issueTotal + 1, 'fix list: header + one row per issue');
  eq(fixRows[0].cells, ['Problem', 'Etsy listing', 'SKU (Etsy)', 'SKU (Shopify)', 'Shopify product', 'What to do', 'Done'],
    'fix list columns');
  const stock = kit.buildStockFile(r);
  const stockRows = csv.parse(stock).records;
  eq(stockRows.length, 8, 'stock file: header + 7 matched listings');
  const candle = stockRows.map(r2 => r2.cells).find(row => row[0] === 'CND-BWX-200');
  eq(candle && [candle[2], candle[3], candle[4]], ['14', '9', '14'], 'candle counts: Etsy 14, Shopify 9, agreed 14');
  const rShop = check.runCheck(etsy, shop, { truth: 'shopify' });
  const candleS = csv.parse(kit.buildStockFile(rShop)).records.map(r2 => r2.cells).find(row => row[0] === 'CND-BWX-200');
  eq(candleS && candleS[4], '9', 'trust Shopify: agreed count follows Shopify');

  const ics = kit.buildICS(new Date(Date.UTC(2026, 11, 8)));
  ok(ics.includes('DTSTART;VALUE=DATE:20270115') && ics.includes('DTSTART;VALUE=DATE:20270129'),
    'calendar carries both dates');
  eq((ics.match(/TRIGGER:-P7D/g) || []).length, 2, 'each event alarms 7 days before');
  eq((ics.match(/TRIGGER:-P1D/g) || []).length, 2, 'each event alarms 1 day before');
  eq(kit.MOVE_STEPS.length, 11, 'move checklist has 11 steps');
  ok(kit.MOVE_STEPS[10].when.includes('29 Jan 2027'), 'last step is the cutoff');
}

console.log('License gate — shipped state (no dev bypass, endpoint-driven)');
{
  eq(license.CONFIG.DEV_MODE, false, 'DEV_MODE ships off');
  eq(license.CONFIG.DEV_KEYS.length, 0, 'no dev keys exist in the shipped source');
  eq(license.CONFIG.VALIDATION_ENDPOINT,
    'https://switchsafe-api-production.up.railway.app/validate',
    'the endpoint is the deployed validation service, not the placeholder');
  const licenseSrc = readFileSync(join(appDir, 'js/license.js'), 'utf8');
  ok(!licenseSrc.includes('SS-DEV'), 'no dev-key string exists anywhere in license.js');

  const realFetch = globalThis.fetch;
  const realEndpoint = license.CONFIG.VALIDATION_ENDPOINT;

  // The unconfigured branch still guards an unwired copy: point
  // the config at the placeholder host and every key gets the same
  // honest answer with NO network call at all.
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls++; throw new Error('must not be called'); };
  try {
    license.CONFIG.VALIDATION_ENDPOINT = 'https://VALIDATION-HOST-NOT-YET-KNOWN/validate';
    const unwired = await license.verify('mem_REAL0001');
    eq(unwired.status, 'unconfigured', 'an unwired copy reports “not wired up” — never a false valid');
    eq(fetchCalls, 0, '…and makes no network call while unwired');
  } finally {
    license.CONFIG.VALIDATION_ENDPOINT = realEndpoint;
    globalThis.fetch = realFetch;
  }

  const empty = await license.verify('  ');
  eq(empty.status, 'invalid', 'empty key is invalid');

  // With the endpoint configured, the verdict comes from the
  // endpoint alone. Stub fetch to stand in for it (no network in
  // tests) — including for the old QA dev key, which is now just
  // another string the endpoint has never heard of.
  license.CONFIG.VALIDATION_ENDPOINT = 'https://validate.stub/validate';
  let lastBody = null;
  try {
    globalThis.fetch = async (url, opts) => {
      lastBody = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ valid: true }) };
    };
    const good = await license.verify('mem_REAL0001');
    eq(good.status, 'valid', 'endpoint says valid → the kit opens');
    eq(lastBody && lastBody.key, 'mem_REAL0001', 'the page sends the endpoint exactly {"key": …}');

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ valid: false }) });
    const refused = await license.verify('mem_REAL0001');
    eq(refused.status, 'invalid', 'endpoint says no → invalid, whatever the key looks like');

    const devAgain = await license.verify('SS-DEV-0000-TEST');
    eq(devAgain.status, 'invalid', 'the old dev key is just another wrong key to the endpoint');

    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
    const httpNo = await license.verify('mem_REAL0001');
    eq(httpNo.status, 'invalid', 'an HTTP refusal from the endpoint → invalid, never valid');

    globalThis.fetch = async () => { throw new Error('network down'); };
    const unreachable = await license.verify('mem_REAL0001');
    eq(unreachable.status, 'error', 'an unreachable endpoint → an honest error, never valid');
  } finally {
    globalThis.fetch = realFetch;
    license.CONFIG.VALIDATION_ENDPOINT = realEndpoint;
  }
}

console.log('File identity — the wrong file can never pass (D4)');
{
  // Current-generation Shopify export: URL handle + plain SKU headings.
  const shopifyCurrent = [
    'Title,URL handle,Description,Vendor,Type,Tags,Published,Option1 name,Option1 value,SKU,Inventory quantity,Price',
    '"Beeswax candle, 200 g",beeswax-candle-200g,,Studio,,handmade,TRUE,Title,Default Title,CND-BWX-200,9,12.00',
    '"Oak serving board, large",oak-serving-board-large,,Studio,,handmade,TRUE,Title,Default Title,OAK-BRD-L,6,46.00'
  ].join('\r\n');
  let msg = '';
  try { schemas.parseEtsy(shopifyCurrent); } catch (e) { msg = e.message; }
  ok(/Shopify products file/.test(msg) && /Etsy/.test(msg),
    'current-generation Shopify file in the Etsy slot is named as the wrong file', msg);
  // The QA worst case: that same file in BOTH slots must never reach an all-clear.
  msg = '';
  try { schemas.parseEtsy(shopifyCurrent); } catch (e) { msg = e.message; }
  ok(msg.length > 0, 'same Shopify file in both slots: the Etsy slot refuses it outright');
  const cs = schemas.parseShopify(shopifyCurrent);
  eq(cs.products.length, 2, 'current-generation Shopify file parses in its own slot');
  eq(cs.products[0].variants[0].sku, 'CND-BWX-200', 'current-gen: plain SKU column read');
  eq(cs.products[0].variants[0].qty, 9, 'current-gen: Inventory quantity column read');
  eq(cs.products[0].variants[0].price, 12, 'current-gen: plain Price column read');

  msg = '';
  try { schemas.parseShopify(etsyText); } catch (e) { msg = e.message; }
  ok(/Etsy listings file/.test(msg) && /Shopify/.test(msg),
    'Etsy file in the Shopify slot is named as the wrong file', msg);

  msg = '';
  try { schemas.parseEtsy('Orders,Order ID,Total\n"someone",123,10'); } catch (e) { msg = e.message; }
  ok(/Etsy listings file/.test(msg), 'an unrelated CSV in the Etsy slot is refused with directions', msg);
}

console.log('Empty exports — an honest “nothing in it”, never an all-clear (D7)');
{
  let msg = '';
  try { schemas.parseEtsy('TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU'); } catch (e) { msg = e.message; }
  ok(/no listings/i.test(msg), 'header-only Etsy file says it has no listings', msg);
  msg = '';
  try { schemas.parseEtsy(etsyText.split('\r\n')[0] + '\r\n,,,,,,,,,,,,,,,'); } catch (e) { msg = e.message; }
  ok(/no listings/i.test(msg), 'Etsy file of blank rows says it has no listings', msg);
  msg = '';
  try { schemas.parseShopify('Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price'); } catch (e) { msg = e.message; }
  ok(/no products/i.test(msg), 'header-only Shopify file says it has no products', msg);
}

console.log('Prices — each side labelled in its own money (D8)');
{
  const eEur = schemas.parseEtsy('TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU\r\n"Test candle",10.00,EUR,3,TEST-1');
  const sPlain = schemas.parseShopify('Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price\r\ntest-candle,"Test candle",TEST-1,3,12.50');
  eq(sPlain.currency, '', 'a plain Shopify export names no currency of its own');
  const pd = check.runCheck(eEur, sPlain, {}).issues.find(i => i.kind === 'price-diff');
  ok(!!pd, 'price difference is still found');
  ok(pd && pd.found.includes('€10.00'), 'the Etsy price keeps its own symbol', pd && pd.found);
  ok(pd && pd.found.includes('Shopify has 12.50'), 'the Shopify price prints bare — not in Etsy’s euros', pd && pd.found);
  ok(pd && !pd.found.includes('€12.50'), 'no euro symbol is ever pasted onto the Shopify figure', pd && pd.found);

  const sUsd = schemas.parseShopify('Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price,Currency\r\ntest-candle,"Test candle",TEST-1,3,12.50,USD');
  eq(sUsd.currency, 'USD', 'a Shopify file that names its currency is believed');
  const pd2 = check.runCheck(eEur, sUsd, {}).issues.find(i => i.kind === 'price-diff');
  ok(pd2 && pd2.found.includes('$12.50'), 'the Shopify price takes the symbol from its own file', pd2 && pd2.found);
}

console.log('Big shops — the title scan stays fast (D5)');
{
  const words = ['candle', 'soap', 'scarf', 'mug', 'basket', 'print', 'card', 'balm',
    'honey', 'linen', 'oak', 'wool', 'clay', 'glass', 'herb'];
  const eRows = ['TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU'];
  const sRows = ['Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price'];
  for (let i = 0; i < 2000; i++) {
    const w = words[i % words.length];
    eRows.push('"' + w + ' handmade gift ' + i + '",10.00,USD,1,ETSY-' + i);
    sRows.push('prod-' + i + ',"' + words[(i + 1) % words.length] + ' handmade gift ' + i + '",SHOP-' + i + ',1,10.00');
  }
  const bigE = schemas.parseEtsy(eRows.join('\r\n'));
  const bigS = schemas.parseShopify(sRows.join('\r\n'));
  const t0 = Date.now();
  const big = check.runCheck(bigE, bigS, {});
  const ms = Date.now() - t0;
  eq(big.stats.etsyListings, 2000, 'all 2,000 listings are checked');
  eq(big.probable.length, 2000, 'every near-match is still found by title');
  ok(ms < 4000, 'the 2,000-row unmatched check finishes in a few seconds', ms + 'ms');
  console.log('    (2,000-row check took ' + ms + 'ms; the old scan took ~32.6s)');
}

console.log('Title scan — the index returns exactly what brute force returned (D5)');
{
  // Deterministic pseudo-random titles from a small word pool, so
  // overlaps, containments and exact ties all occur. All SKUs are
  // disjoint, so every listing goes through the title scan.
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pool = ['oak', 'candle', 'gift', 'set', 'handmade', 'wool', 'scarf', 'large',
    'small', 'red', 'blue', 'natural', 'box', 'with', 'lid', 'the', 'and'];
  const pickTitle = () => {
    const n = 1 + Math.floor(rnd() * 5);
    const parts = [];
    for (let k = 0; k < n; k++) parts.push(pool[Math.floor(rnd() * pool.length)]);
    return parts.join(' ');
  };
  const eRows = ['TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU'];
  const sRows = ['Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price'];
  for (let i = 0; i < 300; i++) eRows.push('"' + pickTitle() + '",10.00,USD,1,EQ-' + i);
  for (let j = 0; j < 300; j++) sRows.push('eq-prod-' + j + ',"' + pickTitle() + '",SQ-' + j + ',1,10.00');
  const eqE = schemas.parseEtsy(eRows.join('\r\n'));
  const eqS = schemas.parseShopify(sRows.join('\r\n'));
  const viaIndex = check.runCheck(eqE, eqS, {}).probable
    .map(p => ({ etsy: p.etsy, handle: p.handle, score: p.score }));
  // The old scan, verbatim: every listing against every product.
  const viaBrute = [];
  eqE.listings.forEach(l => {
    let best = null;
    eqS.products.forEach(p => {
      const s = check.titleScore(l.title, p.title || p.handle);
      if (s >= 0.5 && (!best || s > best.score)) best = { product: p, score: s };
    });
    if (best) viaBrute.push({
      etsy: l.index, handle: best.product.handle,
      score: Math.round(best.score * 100) / 100
    });
  });
  eq(viaIndex, viaBrute, 'indexed scan and brute force agree on all ' + viaBrute.length + ' probable pairs');
}

console.log('SKU matching — case and spaces, wherever they fall (F4)');
{
  const e = schemas.parseEtsy([
    'TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU',
    '"Handmade soap bar",8.00,USD,5,MY SKU 1',
    '"Linen pouch",14.00,USD,2,AB-1',
    '"Wool hat",24.00,USD,3,CD 1'
  ].join('\r\n'));
  const s = schemas.parseShopify([
    'Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price',
    'handmade-soap-bar,"Handmade soap bar",MYSKU1,5,8.00',
    'cotton-pouch,"Cotton pouch",AB1,2,14.00',
    'felt-cap,"Felt cap",CD 2,3,24.00'
  ].join('\r\n'));
  const rr = check.runCheck(e, s, {});
  ok(rr.issues.some(i => i.kind === 'sku-case-space' && i.etsyIndex === 0),
    'internal spaces: “MY SKU 1” vs “MYSKU1” is the case/spaces problem, not a missing match');
  ok(rr.fixes.some(f => f.type === 'sku' && f.from === 'MYSKU1' && f.to === 'MY SKU 1'),
    'internal spaces: the kit queues rewriting the Shopify SKU to Etsy’s spelling');
  const fixed = kit.buildCorrectedShopify(s, rr);
  eq(schemas.parseShopify(fixed.text).byHandle['handmade-soap-bar'].variants[0].sku, 'MY SKU 1',
    'internal spaces: the corrected file carries Etsy’s exact SKU, spaces and all');
  // False-merge guards: a difference beyond case/spaces still separates.
  ok(!rr.issues.some(i => i.kind === 'sku-case-space' && i.etsyIndex === 1),
    'a hyphen is not a space: “AB-1” vs “AB1” are NOT merged');
  ok(rr.issues.some(i => i.kind === 'no-match-etsy' && i.etsyIndex === 1),
    '“AB-1” is honestly reported as having no Shopify match');
  ok(!rr.issues.some(i => i.kind === 'sku-case-space' && i.etsyIndex === 2),
    'a different digit is not a space: “CD 1” vs “CD 2” are NOT merged');
  ok(rr.issues.some(i => i.kind === 'no-match-etsy' && i.etsyIndex === 2),
    '“CD 1” is honestly reported as having no Shopify match');

  // Duplicate detection must not be weakened by the wider net.
  const eDup = schemas.parseEtsy([
    'TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU',
    '"Soap one",8.00,USD,5,DUP 1',
    '"Soap two",9.00,USD,4,DUP1'
  ].join('\r\n'));
  const sDup = schemas.parseShopify([
    'Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price',
    'soap-one,"Soap one",DUP1,5,8.00'
  ].join('\r\n'));
  ok(check.runCheck(eDup, sDup, {}).issues.some(i => i.kind === 'duplicate-sku'),
    'duplicate detection intact: “DUP 1” and “DUP1” on two Etsy listings still collide loudly');

  // The norm change must not turn Shopify's placeholder into options.
  const sDef = schemas.parseShopify([
    'Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Inventory Qty,Variant Price',
    'plain-mug,"Plain mug",Title,Default Title,PM-1,7,11.00'
  ].join('\r\n'));
  eq(sDef.products[0].hasOptions, false, 'a “Default Title” variant is still a simple product');
  eq(sDef.products[0].optionValueSet, {}, '“Default Title” never leaks into the option values');
}

console.log('Title matching — letter-free and non-Latin titles (F5)');
{
  eq(check.titleScore('🎁✨ !!! ***', '🎁✨ !!! ***'), 1,
    'byte-identical emoji/punctuation titles score 1, not 0');
  eq(check.titleScore('🎁✨ !!!', '🎂🎉 ???'), 0,
    'different letter-free titles do not match');
  eq(check.titleScore('手作りキャンドル', '手作りキャンドル'), 1,
    'identical non-Latin titles score 1');
  ok(check.titleScore('手作りキャンドル', '手作りせっけん') < 0.5,
    'different non-Latin titles stay below the bar');
  eq(check.titleScore('Café mug', 'Café mug'), 1,
    'accented titles tokenise as words; identical scores 1');
  eq(check.titleScore('The', 'The'), 1,
    'a stop-word-only title still matches its own twin');

  // End to end: the exact twin is offered as a pair.
  const e = schemas.parseEtsy([
    'TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU',
    '"🎁✨ !!!",5.00,USD,10,GIFT-E',
    '"Plain candle",9.00,USD,4,PC-1'
  ].join('\r\n'));
  const s = schemas.parseShopify([
    'Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price',
    'gift-box,"🎁✨ !!!",GIFT-S,10,5.00',
    'plain-candle,"Plain candle",PC-1,4,9.00'
  ].join('\r\n'));
  const pair = check.runCheck(e, s, {}).probable.find(p => p.etsy === 0);
  ok(!!pair && pair.handle === 'gift-box' && pair.score === 1,
    'the emoji-titled listing is offered its exact twin as a probable pair');
}

console.log('Title scan — Unicode equivalence, index vs brute force (F5)');
{
  // Same discipline as the D5 test, but the word pool now includes
  // accented, non-Latin, stop-word and letter-free fragments, so the
  // new tokeniser is held to the same guarantee: the indexed scan
  // returns exactly what scoring every pair returns.
  let seed = 777;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pool = ['oak', 'candle', 'gift', 'set', 'handmade', 'café', '手作り', 'شمعة',
    '🎁✨ !!!', '🎂🎉', 'the', 'and', 'with', 'rouge', 'kerze', '123'];
  const pickTitle = () => {
    const n = 1 + Math.floor(rnd() * 4);
    const parts = [];
    for (let k = 0; k < n; k++) parts.push(pool[Math.floor(rnd() * pool.length)]);
    return parts.join(' ');
  };
  const eRows = ['TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU'];
  const sRows = ['Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price'];
  for (let i = 0; i < 200; i++) eRows.push('"' + pickTitle() + '",10.00,USD,1,UQ-' + i);
  for (let j = 0; j < 200; j++) sRows.push('uq-prod-' + j + ',"' + pickTitle() + '",UQ2-' + j + ',1,10.00');
  const uE = schemas.parseEtsy(eRows.join('\r\n'));
  const uS = schemas.parseShopify(sRows.join('\r\n'));
  const viaIndex = check.runCheck(uE, uS, {}).probable
    .map(p => ({ etsy: p.etsy, handle: p.handle, score: p.score }));
  const viaBrute = [];
  uE.listings.forEach(l => {
    let best = null;
    uS.products.forEach(p => {
      const sc = check.titleScore(l.title, p.title || p.handle);
      if (sc >= 0.5 && (!best || sc > best.score)) best = { product: p, score: sc };
    });
    if (best) viaBrute.push({
      etsy: l.index, handle: best.product.handle,
      score: Math.round(best.score * 100) / 100
    });
  });
  ok(viaBrute.length > 0, 'the Unicode pool produces probable pairs to compare', 'got 0');
  eq(viaIndex, viaBrute, 'indexed scan and brute force agree on all ' + viaBrute.length + ' Unicode-pool pairs');
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
