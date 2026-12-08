/* SwitchSafe — browser smoke test (jsdom, dev-only).
   The product has zero dependencies; this test is the only thing
   that wants a package, and only to stand in for a browser.
   Run:  npm install jsdom && node test/smoke-dom.mjs
   Loads the real page + real scripts and drives the real flows:
   example render → confirm a title pair → unlock with a membership
   ID (the validation endpoint is stubbed; the shipped page has no
   dev key) → downloads render → recheck → checklist population. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

let JSDOM;
try {
  ({ JSDOM } = await import('jsdom'));
} catch (e) {
  console.log('smoke-dom: jsdom is not installed — this optional browser test is skipped.');
  console.log('To run it:  npm install jsdom   (dev-only, the product itself has zero dependencies)');
  process.exit(0);
}
const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(appDir, 'index.html'), 'utf8');

const dom = new JSDOM(html, {
  url: 'https://switchsafe.example/',
  runScripts: 'outside-only',
  pretendToBeVisual: true
});
const { window } = dom;

// jsdom lacks these; stub the minimum the page touches.
window.URL.createObjectURL = () => 'blob:fake';
window.URL.revokeObjectURL = () => {};
window.HTMLElement.prototype.scrollIntoView = () => {};
window.print = () => {};

let passed = 0, failed = 0;
const ok = (c, name, extra) => {
  if (c) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
};

for (const f of ['csv.js', 'schemas.js', 'check.js', 'kit.js', 'license.js', 'example.js', 'app.js']) {
  window.eval(readFileSync(join(appDir, 'js', f), 'utf8'));
}

// The shipped license module has no dev bypass: the only way in is a
// membership ID the validation endpoint confirms. Stub the endpoint
// (one known-good ID) and point the module at it.
window.SS.license.CONFIG.VALIDATION_ENDPOINT = 'https://validate.stub/validate';
window.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  return { ok: true, json: async () => ({ valid: body.key === 'mem_TEST-0000-0001' }) };
};
const $ = id => window.document.getElementById(id);
const text = id => ($(id) ? $(id).textContent : '');

console.log('Page load — worked example renders itself');
ok(!$('results').hidden, 'results section is visible');
ok(text('example-note').length > 0 && !$('example-note').hidden, 'example is honestly labelled');
ok(text('verdict').includes('12 listings need attention'), 'verdict: 12 need attention', text('verdict').slice(0, 90));
ok(text('stat-cards').includes('Will link') && text('stat-cards').includes('Won’t link'), 'stat cards rendered');
const rows = $('results-body').querySelectorAll('tr');
ok(rows.length === 18, 'problem table shows all 18 planted problems', 'got ' + rows.length);
ok(text('results-body').includes('CND-BWX-200'), 'stock problem row present');
ok(text('sticky-summary').includes('Fix all of it — get the kit, $39 once'), 'sticky summary carries the copy-deck button');
ok($('verdicts-body').querySelectorAll('tr').length === 13, 'every-listing verdict list has 13 rows');
ok($('btn-check').disabled, 'check button waits for the seller’s own files');
ok($('btn-buy').getAttribute('href') === 'https://whop.com/wedding-sheet-co/switchsafe-etsy-to-shopify-move-kit/',
  'buy button points at the live Whop product page');

console.log('Confirm a title pair (the mug)');
const confirmBtn = $('results-body').querySelector('[data-confirm="2|ceramic-mug-speckled"]');
ok(!!confirmBtn, 'mug row offers “Yes — same product”');
confirmBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
ok(text('results-body').includes('MUG-SPK-01'), 'after confirming, the exact fix is named');
ok(!$('results-body').querySelector('[data-confirm="2|ceramic-mug-speckled"]'), 'confirmed pair no longer asks');

console.log('Dismiss a title pair (the gift wrap)');
const dismissBtn = $('results-body').querySelector('[data-dismiss="9|gift-wrap-add-on"]');
ok(!!dismissBtn, 'gift wrap row offers “Not the same”');
dismissBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
ok(text('results-body').includes('WRAP-01'), 'dismissed pair falls back to the plain no-match facts');

console.log('Key gate');
$('kit-key').value = 'XXXX-NOT-A-KEY';
$('key-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await new Promise(r => setTimeout(r, 50));
ok(!$('key-error').hidden && text('key-error').length > 0, 'bogus key gets a plain error, kit stays locked');
ok($('downloads').hidden, 'downloads still hidden');

$('kit-key').value = 'SS-DEV-0000-TEST';
$('key-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await new Promise(r => setTimeout(r, 50));
ok(!$('key-error').hidden && $('downloads').hidden, 'the old dev key unlocks nothing — the bypass is gone');

$('kit-key').value = 'mem_TEST-0000-0001';
$('key-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await new Promise(r => setTimeout(r, 50));
ok(!$('key-success').hidden, 'a membership ID the endpoint confirms unlocks the kit');
ok(!$('downloads').hidden, 'packing slip appears');
const dlNames = [...$('dl-rows').querySelectorAll('.dl-name')].map(e => e.textContent);
ok(dlNames.some(n => n.includes('shopify_products_corrected.csv')), 'corrected Shopify file listed');
ok(dlNames.some(n => n.includes('etsy_fix_list.csv')), 'Etsy fix list listed');
ok(dlNames.some(n => n.includes('stock_reconciled.csv')), 'stock file listed');
ok(dlNames.some(n => n.includes('.ics')), 'calendar file listed');
ok(text('diff-summary').includes('changes 3 cells'), 'diff summary counts the 3 confirmed-flow changes', text('diff-summary').slice(0, 110));
ok(text('recheck-line').includes('problems went in'), 'self-validation line reports before/after');
ok(text('diff-list').includes('MUG-SPK-01'), 'diff list names the written-in SKU');

console.log('Recheck + checklist');
$('btn-recheck').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
ok(text('recheck-line').includes('listings that will link'), 'recheck reports before/after verdicts');
const printBtn = [...$('dl-rows').querySelectorAll('button')].find(b => b.textContent.includes('Print checklist'));
printBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await new Promise(r => setTimeout(r, 120));
ok(text('checklist-steps').includes('Download fresh copies'), 'checklist steps populated');
ok(text('checklist-steps').includes('Fix the Etsy-side problems by hand'),
  'F3: a shop with problems keeps the fix step, word for word');
ok(text('checklist-steps').includes('add missing SKUs, give duplicated SKUs a unique home'),
  'F3: …and its instructions, word for word');
ok(text('checklist-fixes').includes('Stock counts disagree'), 'checklist carries the seller’s fixes');
ok(text('checklist-summary').includes('will link'), 'checklist summary carries the seller’s numbers');

console.log('Real file intake — clean shop, wrong files, empty files (D4/D6/D7)');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function inject(inputId, name, text) {
  const input = $(inputId);
  const file = new window.File([text], name, { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}
const cleanEtsy = [
  'TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU',
  '"Beeswax candle",12.00,USD,14,CND-1',
  '"Oak board",46.00,USD,6,OAK-1'
].join('\r\n');
const cleanShop = [
  'Handle,Title,Variant SKU,Variant Inventory Qty,Variant Price',
  'beeswax-candle,"Beeswax candle",CND-1,14,12.00',
  'oak-board,"Oak board",OAK-1,6,46.00'
].join('\r\n');
inject('file-etsy', 'etsy.csv', cleanEtsy);
await sleep(150);
inject('file-shopify', 'shopify.csv', cleanShop);
await sleep(150);
ok(!$('btn-check').disabled, 'two good files arm the check button');
$('btn-check').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(600);
ok(text('verdict').includes('All 2 listings line up'), 'clean shop gets the all-clear', text('verdict').slice(0, 90));
ok(text('kit-heading') === 'You’re in good shape', 'D6: the kit card softens for a clean shop', text('kit-heading'));
ok(window.document.querySelector('.kit-card').classList.contains('is-clean'),
  'D6: clean framing hides the fix-it contrast pitch');
ok(text('kit-intro').includes('nothing here for the kit to fix'), 'D6: the card sells only convenience', text('kit-intro').slice(0, 90));

// F3: the clean shop's printed checklist must not invent fix work.
// The kit was unlocked earlier in this session, so the clean check
// has already regenerated the downloads for the clean result.
ok(!$('downloads').hidden, 'clean shop: downloads regenerated for the clean result');
const cleanPrintBtn = [...$('dl-rows').querySelectorAll('button')].find(b => b.textContent.includes('Print checklist'));
ok(!!cleanPrintBtn, 'clean shop: the checklist is offered');
cleanPrintBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(150);
ok(!text('checklist-steps').includes('Fix the Etsy-side problems by hand'),
  'F3: a clean shop’s checklist never tells it to fix Etsy-side problems');
ok(text('checklist-steps').includes('Nothing to fix on the Etsy side'),
  'F3: the clean checklist says so plainly instead', text('checklist-steps').slice(0, 140));
ok(text('checklist-steps').includes('Download fresh copies'),
  'F3: the rest of the clean checklist is unchanged');
ok(text('checklist-fixes').includes('Nothing to fix. Every listing matched.'),
  'F3: the clean checklist’s fix table is empty too');

$('btn-example').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(100);
ok(text('kit-heading') === 'The SwitchSafe kit', 'D6: a shop with problems gets the normal kit card back');
ok(!window.document.querySelector('.kit-card').classList.contains('is-clean'), 'D6: clean framing fully restores');

// Same file in the second slot: refused before parsing even starts.
inject('file-etsy', 'etsy.csv', cleanEtsy);
await sleep(150);
inject('file-shopify', 'etsy-again.csv', cleanEtsy);
await sleep(150);
ok(text('dz-shopify').includes('same file as the one in the other slot'),
  'D4: the same file in both slots is refused in plain words', text('dz-shopify').slice(0, 140));

// A current-generation Shopify file in the Etsy slot: named as the wrong file.
$('dz-etsy').querySelector('.file-remove').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await sleep(50);
inject('file-etsy', 'wrong.csv', 'Title,URL handle,SKU,Inventory quantity,Price\r\n"Beeswax candle",beeswax-candle,CND-1,9,12.00');
await sleep(150);
ok(text('dz-etsy').includes('looks like a Shopify products file'),
  'D4: a Shopify file in the Etsy slot is named, with directions', text('dz-etsy').slice(0, 140));

// A header-only Etsy file: an honest “nothing in it”, never an all-clear.
inject('file-etsy', 'empty.csv', 'TITLE,PRICE,CURRENCY_CODE,QUANTITY,SKU');
await sleep(150);
ok(text('dz-etsy').includes('no listings in it'), 'D7: an empty export says so at the dropzone', text('dz-etsy').slice(0, 140));
ok($('btn-check').disabled, 'D7: no check can run on an empty file');

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
