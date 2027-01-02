const db = require('../config/db');
const { isValidDateString } = require('../utils/dateValidation');
const { holds, deniedMessage } = require('../services/permissions');
const { recentCounts, liveStock, stockOn } = require('../services/stockDaily.service');
const { SECTIONS, byLabel, loadArticles } = require('../services/stockArticles.service');
const { openDemand } = require('../services/openDemand.service');
const { STATUS_RANK, stockStatusOf, toPieces, rawLinkError } = require('../services/stockStatus.service');
const { RATE_IN_FORCE } = require('../services/stockRates.service');
const { EPSILON } = require('../services/stitching.service');

// THE STOCK PAGE (2027-01-02): one list of what is in stock, in place of the
// Current Stock, Stock Value and Stock Status (In Hand) pages.
//
// GET /api/stock?date= -- one row per article, with its floors. No date (or
// today's) is LIVE: the last finished count plus today's scans. A past count day
// is the stock HELD that day, by the gap rule. Both come from the saved summary
// (119, stockDaily.service.js), never from the scans.
//
// What each person gets, by the page keys they already held (111):
//   stock and floors           any of stock, stock_value, procurement
//   a past day, and the list   stock_value
//   need, after, status        procurement -- LIVE only: open POs belong to no
//                              past day
//   rupees                     Admin/Owner alone, and never even sent to
//                              anyone else
//
// NEED is what Open marketplace POs still ask for (openDemand.service.js). A
// Packaging or Barcode article is in the recipes by id. Recipes name raw
// material by RAW PRODUCT, in pieces, so with need shown the articles counting
// as one (Stock Setup) are gathered under it, dozens x 12. Until an article is
// linked nothing can be set against it: NOT_LINKED, never a false Short -- and
// the same for a raw product no article counts as yet.
//
// WORTH is today's price, not the cost: the rate in force on the day, rupees per
// the article's own unit, x the quantity. No rate: counted, not valued. NOTHING
// IS ROUNDED (client, 2026-12-22): `exact` is not a rounding to paise -- it
// keeps the 15 significant digits a double holds and drops the binary noise past
// them, so 5 x 12.345 is 61.725, not 61.724999999999994.
//
// A floor's warehouse is floors.warehouse_id. A floor without one groups as
// warehouse null, listed last, never dropped.

const NOT_LINKED = 'Not linked';
const SAMPLE_LINES = 50;

const exact = (n) => Number(n.toPrecision(15));
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const rankOf = (status) => STATUS_RANK[status] ?? Object.keys(STATUS_RANK).length;

// What needs attention first -- Short, the worst first, then Below minimum --
// then by name.
function byNeed(a, b) {
  const rank = rankOf(a.status) - rankOf(b.status);
  if (rank) return rank;
  if (rankOf(a.status) < STATUS_RANK.OK) {
    const gap = (a.after - (a.min_stock || 0)) - (b.after - (b.min_stock || 0));
    if (Math.abs(gap) > EPSILON) return gap;
  }
  return byLabel(a, b);
}

async function floorPlaces() {
  const { rows } = await db.execute(
    'SELECT f.id, f.name, f.warehouse_id, w.name AS warehouse_name FROM floors f LEFT JOIN warehouses w ON w.id = f.warehouse_id');
  return new Map(rows.map((f) => [Number(f.id), {
    floor_id: Number(f.id),
    floor_name: f.name,
    warehouse_id: f.warehouse_id == null ? null : Number(f.warehouse_id),
    warehouse_name: f.warehouse_name ?? null,
  }]));
}

async function ratesOn(date) {
  const { rows } = await db.execute({
    sql: `SELECT r.article_id, r.rate, r.effective_date
            FROM packaging_raw_materials a JOIN article_rates r ON r.id = ${RATE_IN_FORCE('a.id', '?')}`,
    args: [date],
  });
  return new Map(rows.map((r) => [Number(r.article_id), { rate: Number(r.rate), rate_date: r.effective_date }]));
}

const KEYS = ['packs', 'qty', 'out_packs', 'out_qty'];
const sumOf = (list, key) => list.reduce((n, r) => n + (r[key] || 0), 0);

// The list as most people see it: an article is a row of its own.
function articleRow(a, places, rates) {
  const row = {
    kind: 'article', id: a.id, section: a.section, label: a.label,
    category: a.category, item_name: a.item_name, variant: a.variant, unit: a.unit_metric,
  };
  for (const k of KEYS) row[k] = sumOf(places, k);
  row.floors = places;
  if (rates) {
    const rate = rates.get(a.id);
    const worth = (qty) => (rate ? exact(qty * rate.rate) : null);
    Object.assign(row, { rate: rate?.rate ?? null, rate_date: rate?.rate_date ?? null, value: worth(row.qty) });
    row.floors = places.map((p) => ({ ...p, value: worth(p.qty) }));
  }
  return row;
}

const isThere = (row) => row.packs > 0 || row.out_packs > 0;

// The same list set against the open POs.
function rowsWithNeed(articles, rowOf, rawProducts, demand) {
  const rows = [];
  const linkedTo = new Map(rawProducts.map((rp) => [rp.id, []]));
  for (const a of articles) {
    const row = rowOf(a);
    if (a.raw_product_id != null) { linkedTo.get(a.raw_product_id).push({ ...row, min_stock: a.min_stock }); continue; }
    const need = demand.articles.get(a.id) || { total: 0, pos: [] };
    if (!isThere(row) && !need.pos.length && a.min_stock == null) continue;
    // Could count as a raw product but does not yet, so no PO can be set
    // against it. Its own minimum still can.
    const waiting = !rawLinkError(a) && a.min_stock == null;
    const after = round3(row.qty - need.total);
    rows.push({
      ...row, need: waiting ? null : round3(need.total), after: waiting ? null : after, min_stock: a.min_stock,
      status: waiting ? NOT_LINKED : stockStatusOf(after, a.min_stock), pos: need.pos,
    });
  }

  for (const rp of rawProducts) {
    const linked = linkedTo.get(rp.id).sort((x, y) => (toPieces(y.qty, y.unit) || 0) - (toPieces(x.qty, x.unit) || 0) || byLabel(x, y));
    const need = demand.raw.get(rp.id) || { total: 0, pos: [] };
    if (!linked.length && !need.pos.length) continue;
    const pieces = (key) => round3(linked.reduce((n, a) => n + (toPieces(a[key], a.unit) || 0), 0));
    const withMin = linked.filter((a) => a.min_stock != null);
    const min = withMin.length ? round3(withMin.reduce((n, a) => n + (toPieces(a.min_stock, a.unit) || 0), 0)) : null;
    const qty = pieces('qty');
    const after = round3(qty - need.total);
    const row = {
      kind: 'raw', id: rp.id, section: 'raw', label: rp.name, category: 'Raw product', unit: 'pcs',
      packs: sumOf(linked, 'packs'), qty, out_packs: sumOf(linked, 'out_packs'), out_qty: pieces('out_qty'),
      need: round3(need.total), after: linked.length ? after : null, min_stock: min,
      status: linked.length ? stockStatusOf(after, min) : NOT_LINKED, pos: need.pos, articles: linked,
    };
    if (linked.some((a) => 'value' in a)) {
      const priced = linked.filter((a) => a.value != null);
      row.value = priced.length ? priced.reduce((n, a) => exact(n + a.value), 0) : null;
    }
    rows.push(row);
  }
  return rows.sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || byNeed(a, b));
}

async function stock(req, res, next) {
  try {
    const sees = {
      past: holds(req.user, 'stock_value', 'view'),
      need: holds(req.user, 'procurement', 'view'),
      value: !!req.user?.isAdmin,
    };
    const counts = await recentCounts(db);
    const raw = req.query?.date == null ? '' : String(req.query.date).trim();
    const date = raw || counts.day;
    if (!isValidDateString(date)) return res.status(400).json({ message: 'date must be a valid date (YYYY-MM-DD)' });
    if (date > counts.day) return res.status(400).json({ message: 'date cannot be in the future' });
    const live = date === counts.day;
    if (!live && !sees.past) return res.status(403).json({ message: deniedMessage('stock_value', 'view'), code: 'NO_PAGE_ACCESS' });

    const days = sees.past
      ? (await db.execute('SELECT id, count_date FROM stock_counts ORDER BY id DESC')).rows.filter((c) => c.count_date < counts.day)
      : [];
    const past = live ? null : days.find((c) => c.count_date === date);
    if (!live && !past) return res.status(400).json({ message: 'No count on that day' });

    const withNeed = live && sees.need;
    const [found, { articles, rawProducts }, places, rates, demand] = await Promise.all([
      live ? liveStock(db, counts) : stockOn(db, Number(past.id)).then((rows) => ({ rows, scanned_today: null })),
      loadArticles(),
      floorPlaces(),
      sees.value ? ratesOn(date) : null,
      withNeed ? openDemand() : null,
    ]);

    const placesOf = new Map();
    for (const { article_id: id, floor_id: floorId, ...figures } of found.rows) {
      if (!placesOf.has(id)) placesOf.set(id, []);
      placesOf.get(id).push({ ...places.get(floorId), out_packs: 0, out_qty: 0, ...figures });
    }
    for (const list of placesOf.values()) {
      list.sort((a, b) => b.qty - a.qty || String(a.floor_name).localeCompare(String(b.floor_name)));
    }
    const rowOf = (a) => articleRow(a, placesOf.get(a.id) || [], rates);

    const rows = withNeed
      ? rowsWithNeed(articles, rowOf, rawProducts, demand)
      : articles.map(rowOf).filter(isThere)
        .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || byLabel(a, b));

    // The warehouses holding any of it, by name, "none" last.
    const byWarehouse = new Map();
    const totals = { packs: 0, value: 0, missing_rate_articles: 0, missing_rate_packs: 0 };
    for (const a of rows.flatMap((r) => r.articles || [r])) {
      if (rates && a.packs > 0) {
        totals.packs += a.packs;
        if (a.value == null) { totals.missing_rate_articles += 1; totals.missing_rate_packs += a.packs; }
        else totals.value = exact(totals.value + a.value);
      }
      for (const f of a.floors) {
        if (!byWarehouse.has(f.warehouse_id)) {
          byWarehouse.set(f.warehouse_id, { warehouse_id: f.warehouse_id, warehouse_name: f.warehouse_name, ...(rates && { packs: 0, value: 0 }) });
        }
        if (!rates) continue;
        const w = byWarehouse.get(f.warehouse_id);
        w.packs += f.packs;
        w.value = exact(w.value + (f.value || 0));
      }
    }
    const warehouses = [...byWarehouse.values()].sort((a, b) =>
      (a.warehouse_id == null) - (b.warehouse_id == null) || String(a.warehouse_name).localeCompare(String(b.warehouse_name)));

    res.json({
      date,
      today: counts.day,
      live,
      days: days.map((c) => c.count_date),
      last_count: counts.latest?.count_date ?? null,
      scanned_today: found.scanned_today,
      sees: { ...sees, need: withNeed },
      rows,
      total: rows.length,
      warehouses,
      ...(rates && { totals }),
      ...(demand && {
        open_po_count: demand.open_po_count,
        unmapped_line_count: demand.unmapped.length,
        unmapped_samples: demand.unmapped.slice(0, SAMPLE_LINES),
        unlinked_count: rows.filter((r) => r.kind === 'article' && r.status === NOT_LINKED).length,
      }),
    });
  } catch (err) { next(err); }
}

module.exports = { stock };
