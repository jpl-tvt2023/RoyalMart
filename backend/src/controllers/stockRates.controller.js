const db = require('../config/db');
const { logAction, diffFields } = require('../services/auditLog.service');
const { normText } = require('../services/outboundProducts.service');
const { rateError, RATE_IN_FORCE } = require('../services/stockRates.service');
const { IST_DATE, IST_TODAY } = require('../services/stockCount.service');

// The stock rate card (migration 109) -- /api/stock-rates, ADMIN/OWNER ONLY.
//
// What an article is worth TODAY, not what it cost (client, 2026-12-16): an
// Admin sets rupees per the article's own unit (per dozen, pc, kg) as often
// as daily, by hand or by XLSX. Every change is kept, dated (article_rates,
// UNIQUE per article and day): the rate in force on day D is the newest row
// dated on or before D, so the Stock value tab can price any past count day
// at that day's rates. A second change on the same day replaces that day's
// rate, earlier days stay.
//
// A rate takes effect WHEN IT IS SAVED (client, 2026-12-22): its day is the
// IST day of the save, never typed in, so nothing can be backdated. The page
// shows the save time as "Effective from"; the calculation goes by the day.
// An effective_date in a request body is ignored. A rate is kept exactly as
// typed, any number of decimals (rateError).

const BULK_LIMIT = 5000;
const NOT_FOUND = 'Article not found';

const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
const tripleKey = (c, i, v) => [c, i, v].map((x) => normText(x).toLowerCase()).join('|');
const articleText = (r) => `${r.category} · ${r.item_name}${r.variant ? ` · ${r.variant}` : ''}`;

async function istToday(client = db) {
  return (await client.execute(`SELECT ${IST_TODAY} AS d`)).rows[0].d;
}

// When a rate took effect, to the minute: its save time (created_at, bumped by
// a same-day replace), when it was saved on its own day -- every rate since
// 2026-12-22. NULL for an older rate that was backdated by hand: only its day
// is known. `r` is the article_rates alias.
const EFFECTIVE_AT = `CASE WHEN ${IST_DATE('r.created_at')} = r.effective_date THEN r.created_at END`;

// GET /api/stock-rates -- every article that has been stickered or has a rate,
// with the rate in force today. The page's table and its XLSX download (the
// download's columns are the upload's, so a sheet round-trips).
async function list(req, res, next) {
  try {
    const { rows } = await db.execute(
      `SELECT prm.id AS article_id, prm.category, prm.item_name, NULLIF(prm.variant, '') AS variant, prm.unit_metric,
              r.rate, r.effective_date, ${EFFECTIVE_AT} AS effective_at,
              r.created_at AS rate_set_at, u.name AS rate_set_by,
              EXISTS (SELECT 1 FROM label_batches b WHERE b.article_id = prm.id) AS stickered
         FROM packaging_raw_materials prm
         LEFT JOIN article_rates r ON r.id = ${RATE_IN_FORCE('prm.id', IST_TODAY)}
         LEFT JOIN users u ON u.id = r.created_by
        WHERE EXISTS (SELECT 1 FROM label_batches b WHERE b.article_id = prm.id)
           OR EXISTS (SELECT 1 FROM article_rates x WHERE x.article_id = prm.id)
        ORDER BY prm.category COLLATE NOCASE, prm.item_name COLLATE NOCASE, prm.variant COLLATE NOCASE`
    );
    const shaped = rows.map((r) => ({
      article_id: Number(r.article_id),
      category: r.category,
      item_name: r.item_name,
      variant: r.variant,
      unit_metric: r.unit_metric,
      rate: r.rate == null ? null : Number(r.rate),
      effective_date: r.effective_date ?? null,
      effective_at: r.effective_at ?? null,
      rate_set_at: r.rate_set_at ?? null,
      rate_set_by: r.rate_set_by ?? null,
      stickered: !!Number(r.stickered),
    }));
    res.json({ rows: shaped, total: shaped.length, page: 1, page_size: shaped.length, today: await istToday() });
  } catch (err) { next(err); }
}

// GET /api/stock-rates/:articleId/history -- every dated rate, newest first.
async function history(req, res, next) {
  try {
    const id = parseId(req.params.articleId);
    const art = id == null ? [] : (await db.execute({
      sql: `SELECT id, category, item_name, NULLIF(variant, '') AS variant, unit_metric FROM packaging_raw_materials WHERE id = ?`,
      args: [id],
    })).rows;
    if (!art.length) return res.status(404).json({ message: NOT_FOUND });
    const { rows } = await db.execute({
      sql: `SELECT r.effective_date, ${EFFECTIVE_AT} AS effective_at, r.rate, r.created_at, u.name AS set_by
              FROM article_rates r LEFT JOIN users u ON u.id = r.created_by
             WHERE r.article_id = ? ORDER BY r.effective_date DESC`,
      args: [id],
    });
    const shaped = rows.map((r) => ({
      effective_date: r.effective_date,
      effective_at: r.effective_at ?? null,
      rate: Number(r.rate),
      set_at: r.created_at,
      set_by: r.set_by ?? null,
    }));
    res.json({ article: { ...art[0], id: Number(art[0].id) }, rows: shaped, total: shaped.length, page: 1, page_size: shaped.length });
  } catch (err) { next(err); }
}

// One rate into the card, inside the caller's transaction. Returns 'new' or
// 'replaced' (that day already had a rate for the article).
async function upsertRate(tx, articleId, rate, date, userId) {
  const { rows } = await tx.execute({
    sql: 'SELECT rate FROM article_rates WHERE article_id = ? AND effective_date = ?',
    args: [articleId, date],
  });
  await tx.execute({
    sql: `INSERT INTO article_rates (article_id, rate, effective_date, created_by)
          VALUES (?, ?, ?, ?)
          ON CONFLICT (article_id, effective_date) DO UPDATE SET
            rate = excluded.rate, created_by = excluded.created_by, created_at = datetime('now')`,
    args: [articleId, rate, date, userId],
  });
  return rows.length ? 'replaced' : 'new';
}

// POST /api/stock-rates/bulk { rows: [{ category, item_name, variant,
// unit_metric?, rate }] } -- the XLSX upload, effective today (IST). Each row
// names an article by its catalog triple (case and spacing ignored, blank
// variant = none). A filled Unit must be the article's own -- a per-pc rate
// uploaded for an article kept in dozens would value it twelve times wrong. A
// blank rate is skipped, never a clear. All or nothing per request, one audit
// row.
async function bulkUpsert(req, res, next) {
  try {
    const { rows: input } = req.body || {};
    if (!Array.isArray(input) || input.length === 0) {
      return res.status(400).json({ message: 'rows must be a non-empty array' });
    }
    if (input.length > BULK_LIMIT) return res.status(400).json({ message: `Too many rows; max ${BULK_LIMIT}` });
    const date = await istToday();

    const { rows: articles } = await db.execute(
      'SELECT id, category, item_name, variant, unit_metric FROM packaging_raw_materials'
    );
    const byKey = new Map(articles.map((a) => [tripleKey(a.category, a.item_name, a.variant), a]));

    const skipped = [];
    const seen = new Map(); // article id -> sheet row, so a repeat is reported, not silently last-wins
    const good = [];
    input.forEach((raw, i) => {
      const r = raw || {};
      const row = i + 2; // the sheet's own row number, under its header
      const art = byKey.get(tripleKey(r.category, r.item_name, r.variant));
      if (!art) { skipped.push({ row, reason: 'Article not in the catalog' }); return; }
      const unit = normText(r.unit_metric);
      if (unit && unit.toLowerCase() !== normText(art.unit_metric).toLowerCase()) {
        skipped.push({ row, reason: `Unit is ${art.unit_metric} in the catalog` });
        return;
      }
      if (normText(r.rate) === '') { skipped.push({ row, reason: 'No rate' }); return; }
      const err = rateError(r.rate);
      if (err) { skipped.push({ row, reason: err }); return; }
      const id = Number(art.id);
      if (seen.has(id)) { skipped.push({ row, reason: `Same article as row ${seen.get(id)}` }); return; }
      seen.set(id, row);
      good.push({ id, rate: Number(String(r.rate).trim()) });
    });

    let inserted = 0;
    let updated = 0;
    const tx = await db.transaction('write');
    try {
      for (const g of good) {
        const what = await upsertRate(tx, g.id, g.rate, date, req.user.id);
        if (what === 'new') inserted++;
        else updated++;
      }
      await logAction({
        client: tx,
        userId: req.user.id,
        actionType: 'STOCK_RATES_UPLOAD',
        description: `Stock rates for ${date}: +${inserted} new, ~${updated} replaced, !${skipped.length} skipped`,
        entityType: 'stock_rates',
      });
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    res.json({ inserted, updated, skipped, effective_date: date });
  } catch (err) { next(err); }
}

// PUT /api/stock-rates/:articleId { rate } -- one rate, from the page's Edit
// form, effective today (IST).
async function setOne(req, res, next) {
  try {
    const id = parseId(req.params.articleId);
    const art = id == null ? [] : (await db.execute({
      sql: `SELECT id, category, item_name, NULLIF(variant, '') AS variant, unit_metric FROM packaging_raw_materials WHERE id = ?`,
      args: [id],
    })).rows;
    if (!art.length) return res.status(404).json({ message: NOT_FOUND });
    const err = rateError(req.body?.rate);
    if (err) return res.status(400).json({ message: err });
    const date = await istToday();
    const rate = Number(String(req.body.rate).trim());

    const tx = await db.transaction('write');
    try {
      const { rows: before } = await tx.execute({
        sql: `SELECT rate FROM article_rates WHERE id = ${RATE_IN_FORCE('?', '?')}`,
        args: [id, date],
      });
      await upsertRate(tx, id, rate, date, req.user.id);
      await logAction({
        client: tx,
        userId: req.user.id,
        actionType: 'STOCK_RATE_UPDATE',
        description: `Stock rate of ${articleText(art[0])} set to ${rate} per ${art[0].unit_metric} from ${date}`,
        entityType: 'stock_rate',
        entityId: id,
        changes: diffFields({ rate: before.length ? Number(before[0].rate) : null }, { rate }, ['rate']),
      });
      await tx.commit();
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    res.json({ article_id: id, rate, effective_date: date });
  } catch (err) { next(err); }
}

module.exports = { list, history, bulkUpsert, setOne };
