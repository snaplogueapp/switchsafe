# SwitchSafe — the product

**One job:** before a seller moves their Etsy↔Shopify sync off Shopify's Marketplace Connect (Etsy support ends **29 January 2027**), SwitchSafe checks their two shop exports and hands back exactly which listings will link, which won't (and why), the reconciled stock counts, and the corrected files — for **$39 once**, never a subscription.

**Promise (verbatim everywhere):** *Every listing linked, every stock count right — one check, $39 once, never a subscription.*

Everything runs **in the seller's browser**. Files are read locally, checked locally, and the kit's files are generated locally. There is no server, no account, no upload, and no API integration with Etsy or Shopify. The only network call the product can ever make is the optional license-key validation (see Launch wiring).

---

## Run it / host it

It's a static site. No build step, no dependencies.

- **Locally:** `python3 -m http.server 8000` in this folder, then open `http://localhost:8000`. (Opening `index.html` by double-click also works in most browsers.)
- **Hosted:** drop the folder on any static host (Cloudflare Pages, Netlify, GitHub Pages, an S3 bucket). Nothing server-side is required for the free check or the kit generation.

The page opens on a **worked example** — a made-up shop (the fixtures in `fixtures/`) with one of every problem planted in it — so a seller sees exactly what the check does before trusting it with real files. Dropping in their own two files replaces it.

## How it works

1. **Free check (never gated).** Seller drops in the Etsy listings download and the Shopify products export. The checker reports, in plain language, per listing:
   - SKUs missing, duplicated, or only on one side
   - SKUs that differ only by case or spaces
   - simple-vs-variant structure mismatches
   - **variation values** that don't line up (not just a yes/no flag)
   - **stock counts that disagree** — the check the rival doesn't run at all
   - prices that disagree
   - title-only probable matches, which count **only after the seller confirms them** ("Yes — same product" / "Not the same")
   - a verdict per listing: **Safe / Fix first / Will break**
2. **Source of truth.** Where the shops disagree, the seller picks which shop is right (Etsy or Shopify). Fixes and agreed stock counts follow that choice.
3. **The kit ($39 once, key-gated).** Only the file-writing is sold; the diagnosis stays free. The kit generates, in the browser:
   - `shopify_products_corrected.csv` — the seller's own export with single cells rewritten (SKU alignments, written-in SKUs for confirmed pairs, stock counts set from the trusted shop). Every untouched cell is **byte-for-byte their file** — the generator splices recorded character spans instead of re-serialising — and a cell-by-cell change list is shown before download. The kit **re-runs the whole check on its own corrected file** and reports the before/after counts (import-safety validation + recheck mode).
   - `etsy_fix_list.csv` — every problem, in plain language, in order, with a Done column.
   - `stock_reconciled.csv` — both counts side by side, one agreed count per matched listing.
   - A **printable move checklist** (11 dated steps + the seller's own fixes) — print view, made for the corkboard.
   - `switchsafe_move_dates.ics` — 15 Jan (switch day) and 29 Jan 2027 (cutoff), each with alarms 7 days and 1 day before.
4. Duplicate-SKU cells are **never auto-fixed** — when two listings claim one SKU, there is no safe automatic answer, so the kit says so instead of guessing.

## Files

```
index.html            the page (copy: build-inputs/copy.md, verbatim)
css/switchsafe.css    the designer's stylesheet, dropped in untouched
css/app.css           builder supplement (2 components, same tokens)
js/csv.js             RFC-4180 reader/writer with per-field span tracking
js/schemas.js         Etsy + Shopify export parsers (real formats, doc-verified)
js/check.js           the checking engine (pure, DOM-free, unit-tested)
js/kit.js             kit generators + self-validation + move steps
js/license.js         Whop license-key verification module + dev bypass
js/example.js         the worked example (generated from fixtures/)
js/app.js             page wiring and state
fixtures/             planted test shops + frozen expectations
test/run-tests.mjs    engine test suite (46 checks, no dependencies)
test/smoke-dom.mjs    browser smoke test (29 checks, needs jsdom — dev only)
```

Column formats were verified against platform documentation (Dec 2026): Etsy's Download Data file (`TITLE … SKU`, one row per listing, variation SKUs comma-joined in one cell, QUANTITY is a listing total) and Shopify's product export in both header generations (`Handle`/`Variant SKU`/`Variant Inventory Qty` and `URL handle`/`SKU`/`Inventory quantity`). Multi-location Shopify stores get no stock column in the product export — the checker detects that and says so instead of guessing.

## Tests

```
node test/run-tests.mjs              # 46 passed — engine, kit, license
npm install jsdom                    # dev only, once
node test/smoke-dom.mjs              # 29 passed — full page flows in a DOM
```

The fixtures plant one of every problem: a stock disagreement (14 vs 9), a case-only SKU difference, a blank Shopify SKU behind a title match, a simple-here/variants-there product, a missing variation value (Blue vs Yellow), a duplicated SKU, a price difference, a Shopify-only SKU, and one perfectly clean variation listing. `fixtures/expected.json` freezes the expected stats, verdicts and issue counts.

## Launch wiring (the only unfinished pieces — by design)

1. **Whop checkout link.** `index.html` → `#btn-buy` currently points at `#kit`. Set it to the real Whop checkout URL for the kit product.
2. **License validation endpoint.** `js/license.js` → `CONFIG.VALIDATION_ENDPOINT` is empty. Whop validates keys at `POST https://api.whop.com/api/v2/memberships/{license_key}/validate_license`, but the company API key must not sit in a public page — point the endpoint at a tiny proxy (one serverless function) that holds the key and forwards `{license_key, product}`. Until then, real keys honestly report "not wired up" rather than pretending.
3. **Turn off the dev bypass.** `js/license.js` → `CONFIG.DEV_MODE` is `true` so QA can test the full flow with the key **`SS-DEV-0000-TEST`**. Set it to `false` before launch. The free check is never gated either way.

## Known limits (stated on the page too, in the FAQ's spirit)

- Etsy's file covers active listings only — drafts and sold-out listings can't be checked, and the page's education copy says why that order matters.
- Etsy stores one total quantity per variation listing, so variation stock is reconciled as a listing total with the basis printed on the row; a single total is never split across variants automatically.
- Prices are compared and flagged, never rewritten — money is the seller's to set.
