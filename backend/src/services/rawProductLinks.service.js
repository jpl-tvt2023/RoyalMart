// Which raw product a stickered article most likely counts as (migration 114).
// SERVER ONLY, pure, no client twin: the review modal shows the suggestion the
// server sends, and a person confirms or changes every one before it is saved.
//
// The two lists name the same goods differently. A raw product is a broad
// bucket with a short name -- WB, LM, Ankle Socks - Black -- and an article is
// finer -- Handkerchief / 1200 WB, Handkerchief / White Border - 25 dz, Socks /
// Ankle Crown Black. Short codes are decoded by the SKUs that use them: a SKU
// whose recipe holds ONLY that raw product describes it in words ("Handkerchief
// - White Border (pack of 6)" for WB). products.description is read rather than
// the vendor's description, which is sometimes another SKU's text.
//
// The rule: a raw product's keys are its own name's words plus each such
// description's words, filler dropped. It matches an article when every word of
// one of its keys is among the article's words. The suggestion is the match with
// the most words -- so Woollen Full Black goes to Woolen Socks - Full - Black,
// not Full Socks - Black. A tie, or no match, suggests nothing.

const { rawLinkError } = require('./stockStatus.service');

// Spellings that mean the same thing in this catalog.
const SYNONYMS = {
  woollen: 'woolen', gray: 'grey', color: 'colour', colors: 'colour', colours: 'colour',
  caps: 'cap', handkercheif: 'handkerchief', hankerchief: 'handkerchief',
};

// Words that say what kind of goods, or how they are packed, but not which.
const FILLER = new Set([
  'handkerchief', 'socks', 'sock', 'multicolour', 'ladies', 'pack', 'of', 'and',
  'dz', 'doz', 'dozen', 'pcs', 'pc', 'piece', 'pieces',
]);

// A count or a size in the name: 25, 1200, 25dz, 38".
const NUMERIC = /^\d+(dz|doz|pcs|pc)?$/;

function words(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => SYNONYMS[w] || w)
    .filter((w) => !FILLER.has(w) && !NUMERIC.test(w));
}

// A SKU description up to its "(pack of N)".
const descriptionWords = (description) => words(String(description ?? '').split('(')[0]);

// rawProducts: [{ id, name, descriptions: [SKU descriptions] }] -> each with the
// word sets it can be matched by. Built once per request.
function rawProductKeys(rawProducts) {
  return rawProducts.map((rp) => {
    const keys = [words(rp.name), ...(rp.descriptions || []).map(descriptionWords)]
      .filter((k) => k.length)
      .map((k) => new Set(k));
    return { id: rp.id, keys };
  });
}

// The id of the raw product this article most likely counts as, or null.
function suggestRawProduct(article, keyed) {
  if (rawLinkError(article)) return null;
  const have = new Set(words(`${article.item_name ?? ''} ${article.variant ?? ''}`));
  if (!have.size) return null;

  let best = 0;
  let bestIds = [];
  for (const rp of keyed) {
    let score = 0;
    for (const key of rp.keys) {
      if ([...key].every((w) => have.has(w))) score = Math.max(score, key.size);
    }
    if (!score) continue;
    if (score > best) { best = score; bestIds = [rp.id]; }
    else if (score === best && !bestIds.includes(rp.id)) bestIds.push(rp.id);
  }
  return bestIds.length === 1 ? bestIds[0] : null;
}

module.exports = { words, rawProductKeys, suggestRawProduct };
