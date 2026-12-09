// Harness: extracts the PURE section from the userscript and tests it
// against a fixture built from the live-observed eBay card text order
// (research 2026-12-09: li.s-card, .s-card__title/.s-card__price,
// shipping/bids/Buy It Now as attribute-row text, /itm/<id> hrefs).
const fs = require('fs');
const path = require('path');
const { parseHTML } = require('linkedom');

const src = fs.readFileSync(path.join(__dirname, '..', 'ebay-deal-alert.user.js'), 'utf8');
const pure = src.split('// ==PURE START==')[1].split('\n').slice(1).join('\n').split('// ==PURE END==')[0];
const api = new Function(pure + `
  return { extractItemId, parseMoney, parseShipping, median, trimmedMedian,
           isBlockedTitle, dealCheck, buildSearchUrl, parseListings, parseListingsGeneric };`)();

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (ok ? '' : ` — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));
  ok ? pass++ : fail++;
}

// money / shipping / ids
eq('parseMoney plain', api.parseMoney('$420.00'), 420);
eq('parseMoney commas', api.parseMoney('$1,299.99'), 1299.99);
eq('parseMoney range rejected', api.parseMoney('$10.00 to $25.00'), null);
eq('parseMoney none', api.parseMoney('Best Offer'), null);
eq('shipping paid', api.parseShipping('+$5.99 delivery'), 5.99);
eq('shipping free', api.parseShipping('Free delivery'), 0);
eq('shipping unknown = null', api.parseShipping('Located in United States'), null);
eq('item id', api.extractItemId('https://www.ebay.com/itm/356123456789?_skw=x&hash=y'), '356123456789');
eq('item id slug', api.extractItemId('https://www.ebay.com/itm/Pokemon-Box/356123456789'), '356123456789');

// median / trimmed median
eq('median odd', api.median([3, 1, 2]), 2);
eq('median even', api.median([1, 2, 3, 4]), 2.5);
eq('trimmed needs 8+', api.trimmedMedian([10, 20, 30]), null);
eq('trimmed drops outliers', api.trimmedMedian([5, 100, 102, 104, 106, 108, 110, 5000]), 105);

// blocked titles
eq('blocked proxy', api.isBlockedTitle('Charizard PROXY card'), true);
eq('blocked empty box', api.isBlockedTitle('Pokemon ETB empty box only'), true);
eq('clean title passes', api.isBlockedTitle('OP-04 booster box english sealed'), false);

// deal logic
eq('deal 30% below', api.dealCheck(70, 100, 20, 0).deal, true);
eq('no deal 10% below', api.dealCheck(90, 100, 20, 0).deal, false);
eq('max price deal', api.dealCheck(49, null, 20, 50).deal, true);
eq('no reference no deal', api.dealCheck(49, null, 20, 0).deal, false);
eq('zero total no deal', api.dealCheck(0, 100, 20, 0).deal, false);

// URL building (params verified live 2026-12-09)
eq('newly listed BIN url', api.buildSearchUrl('OP-04 booster box', {}),
   'https://www.ebay.com/sch/i.html?_nkw=OP-04+booster+box&_ipg=60&LH_BIN=1&_sop=10&rt=nc');
eq('sold url has LH_Sold', api.buildSearchUrl('x', { sold: true }).includes('LH_Sold=1'), true);
eq('auction url ending soonest', api.buildSearchUrl('x', { auction: true }).includes('_sop=1'), true);

// DOM parsing fixture — text/forms exactly as observed live
const html = `<ul class="srp-results">
<li class="s-card">
  <a class="s-card__link" href="https://www.ebay.com/itm/356111111111?_skw=pokemon&hash=abc"><img class="s-card__image" src="https://i.ebayimg.com/images/g/aaa/s-l500.webp"></a>
  <div class="s-card__title">Pokemon TCG First Partner Illustration Collection Box Series 2</div>
  <div class="s-card__subtitle">Brand New</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$25.99</span></div>
  <div class="s-card__attribute-row">+$5.99 delivery</div>
  <div class="s-card__attribute-row">Buy It Now or Best Offer</div>
  <div class="s-card__attribute-row">Listed 9m ago</div>
</li>
<li class="s-card">
  <a class="s-card__link" href="https://www.ebay.com/itm/356222222222?hash=def"><img class="s-card__image" src="https://i.ebayimg.com/images/g/bbb/s-l500.webp"></a>
  <div class="s-card__title">One Piece Card Game Kingdoms of Intrigue Booster Box (OP-04)</div>
  <div class="s-card__subtitle">Brand New</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$420.00</span></div>
  <div class="s-card__attribute-row">+$8.15 delivery</div>
  <div class="s-card__attribute-row">Buy It Now</div>
</li>
<li class="s-card">
  <a class="s-card__link" href="https://www.ebay.com/itm/356333333333"><img class="s-card__image" src="x"></a>
  <div class="s-card__title">Bandai One Piece Shanks IB-10 English</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$31.00</span></div>
  <div class="s-card__attribute-row">2 bids</div>
  <div class="s-card__attribute-row">+$8.12 delivery</div>
</li>
<li class="s-card">
  <a class="s-card__link" href="https://www.ebay.com/itm/356444444444"><img class="s-card__image" src="x"></a>
  <div class="s-card__title">Pokemon single card - choose your card</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$1.00 to $50.00</span></div>
  <div class="s-card__attribute-row">Free delivery</div>
  <div class="s-card__attribute-row">Buy It Now</div>
</li>
<li class="s-card">
  <a class="s-card__link" href="https://www.ebay.com/itm/356111111111?hash=dup"><img class="s-card__image" src="x"></a>
  <div class="s-card__title">Duplicate of first card</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$25.99</span></div>
  <div class="s-card__attribute-row">Free delivery</div>
</li>
</ul>`;
const { document } = parseHTML(html);
const listings = api.parseListings(document);
eq('parsed count (range + dup dropped)', listings.length, 3);
eq('first total = price+shipping', listings[0].total, 31.98);
eq('first BIN', listings[0].buyItNow, true);
eq('second total', listings[1].total, 428.15);
eq('auction bids', listings[2].bids, 2);
eq('auction not BIN', listings[2].buyItNow, false);
eq('clean url', listings[0].url, 'https://www.ebay.com/itm/356111111111');

// sold fixture
const soldHtml = `<ul class="srp-results"><li class="s-card">
  <div class="s-card__caption">SOLD DEC 9, 2026</div>
  <a class="s-card__link" href="https://www.ebay.com/itm/356555555555"><img class="s-card__image" src="x"></a>
  <div class="s-card__title">One Piece OP-17 Booster Box EN</div>
  <div class="s-card__attribute-row"><span class="s-card__price">$214.78</span></div>
  <div class="s-card__attribute-row">1 bid</div>
  <div class="s-card__attribute-row">+$170.72 delivery</div>
</li></ul>`;
const sold = api.parseListings(parseHTML(soldHtml).document);
eq('sold parsed', sold.length, 1);
eq('sold flag', sold[0].sold, true);
eq('sold total includes shipping', sold[0].total, 385.5);


// generic fallback: unknown class names, only /itm/ links + text rows
const genericHtml = `<div class="whatever"><div class="xyz-card">
  <a href="https://www.ebay.com/itm/356777777777?hash=z"><img alt="One Piece OP-04 Booster Box English Sealed Image 1 of 3"></a>
  <div><a href="https://www.ebay.com/itm/356777777777">One Piece OP-04 Booster Box English Sealed</a></div>
  <div>Brand New</div><div>$420.00</div><div>+$8.15 delivery</div><div>Buy It Now</div>
</div><div class="xyz-card">
  <a href="https://www.ebay.com/itm/356888888888">Pokemon 151 Booster Bundle Sealed</a>
  <div>$59.99</div><div>Free delivery</div><div>Buy It Now or Best Offer</div>
</div></div>`;
const gen = api.parseListings(parseHTML(genericHtml).document);
eq('generic fallback count', gen.length, 2);
eq('generic total with shipping', gen[0].total, 428.15);
eq('generic free shipping total', gen[1].total, 59.99);
eq('generic title', gen[0].title, 'One Piece OP-04 Booster Box English Sealed');


eq('condition filter in url', api.buildSearchUrl('x', {condition:'1000'}).includes('LH_ItemCondition=1000'), true);
eq('location filter in url', api.buildSearchUrl('x', {location:'1'}).includes('LH_PrefLoc=1'), true);
eq('no filters by default', api.buildSearchUrl('x', {}).includes('LH_PrefLoc'), false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
