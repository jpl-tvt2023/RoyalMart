const db = require('../config/db');
const { logAction } = require('../services/auditLog.service');
const { normOperator, operatorError, scanFieldsError } = require('../services/barcodeStation.service');
const { IST_TODAY } = require('../services/stockCount.service');
const { recentCounts, summaryStatements } = require('../services/stockDaily.service');

// Daily stock counts -- Barcode Station phase 2 (migrations 102, 103): the public
// station's half, /api/station/counts/today... (station.routes.js, stationAuth).
// The person at the PC is the typed `operator`, the audit user the
// barcode-station system user. The portal's Stock page is stock.controller.js.
//
// THE COUNT IS THE IST DAY (103). Nobody starts or closes a count: the day's
// first scan creates its row, every scan that day joins it, and midnight IST
// finishes it. Every day with a scan is a full count.
//
// The status rules -- In Stock, Out, held on a past day -- are written down in
// stockCount.service.js. A scan saves its packs and moves the day's summary on
// (119, stockDaily.service.js), which every figure is read from.
//
// WHAT THE STATION NEVER LEARNS: whether a pack was Out. A scan answers
// counted / already counted / unknown key, plus the pack, the floor it moved
// from (counted) or the floor it was already counted on today.
//
// LOCATION COMES ONLY FROM SCANS (client, 2026-11-27). An entry has no floor
// (106) and the sticker prints none, so a pack has NO location until its first
// scan. Packs move between floors as a matter of course: a pack may be scanned
// on any floor and is then on that floor -- nothing is flagged. ONE SCAN PER
// PACK PER DAY: the day's first scan stands, and every later scan that day is
// rejected, on any floor.
//
// Scans are NOT audited one by one: the scan rows are the record (who, when,
// which floor), and a row per scan would flood audit_logs. The day's first
// scan, which creates its count, is.

const num = (v) => (v == null ? 0 : Number(v));

const ARTICLE_LABEL_SQL = (a) => `${a}.category || ' · ' || ${a}.item_name || CASE WHEN ${a}.variant <> '' THEN ' · ' || ${a}.variant ELSE '' END`;

// One pack, named the way everyone may see it: batch # and label no, never the
// key. `keyCol` is the SQL holding the label_key to join on.
const PACK_COLS = `
  k.batch_id, k.label_no, b.label_count, b.pack_size, v.name AS vendor_name,
  prm.category, prm.item_name, NULLIF(prm.variant, '') AS variant, prm.unit_metric`;
const PACK_JOINS = (keyCol) => `
  JOIN label_keys k               ON k.label_key = ${keyCol}
  JOIN label_batches b            ON b.id = k.batch_id
  JOIN outbound_vendors v         ON v.id = b.outbound_vendor_id
  JOIN packaging_raw_materials prm ON prm.id = b.article_id`;

const shapePack = (r) => ({
  batch_id: num(r.batch_id),
  label_no: num(r.label_no),
  label_count: num(r.label_count),
  pack_size: num(r.pack_size),
  vendor_name: r.vendor_name,
  category: r.category,
  item_name: r.item_name,
  variant: r.variant,
  unit_metric: r.unit_metric,
});

const COUNT_COLS = 'id, count_date, started_by, started_at';

const shapeCount = (r) => (r ? {
  id: num(r.id),
  count_date: r.count_date,
  started_by: r.started_by,
  started_at: r.started_at,
} : null);

// Today in IST, as the database sees it -- one clock for every write and read.
async function istToday(client = db) {
  return (await client.execute(`SELECT ${IST_TODAY} AS d`)).rows[0].d;
}

// A day's total (118). The count carries it, so nothing counts the day's scans
// again -- except while it is NULL, before the first scan taken since 118.
const SCANNED_SQL = 'COALESCE(c.scanned, (SELECT COUNT(*) FROM stock_count_scans s WHERE s.count_id = c.id))';

// ===========================================================================
// STATION (stationAuth)
// ===========================================================================

// What is left to find today: the packs scanned on the last finished count and
// not yet today, on the floor and article they were last seen as. A sticker never
// scanned is not waited for (client, 2026-12-16: it counts only from its first
// scan), and neither is a pack that was Out -- if either turns up it is simply
// counted, and nothing says it had been Out.
//
// All of it is in the saved summary (119): two days' rows, about 400, however
// many packs there are. Every phone asks for this once a minute while it scans.
async function progressOf({ today, latest }) {
  const ids = [today, latest].filter(Boolean).map((c) => c.id);
  if (!ids.length) return { scanned: 0, to_go: 0, by_operator: [], by_floor: [], by_article: [] };
  const [daily, people, floors] = await Promise.all([
    db.execute({
      sql: `SELECT d.count_id, d.floor_id, d.article_id, d.last_packs, ${ARTICLE_LABEL_SQL('prm')} AS article
              FROM stock_daily d JOIN packaging_raw_materials prm ON prm.id = d.article_id
             WHERE d.count_id IN (${ids.map(() => '?').join(', ')}) AND d.last_packs <> 0`,
      args: ids,
    }),
    today ? db.execute({
      sql: 'SELECT operator, scanned FROM stock_count_people WHERE count_id = ? ORDER BY scanned DESC, operator',
      args: [today.id],
    }) : { rows: [] },
    db.execute('SELECT id, name FROM floors'),
  ]);

  const floorName = new Map(floors.rows.map((f) => [num(f.id), f.name]));
  const byFloor = new Map();
  const byArticle = new Map();
  for (const r of daily.rows) {
    const fid = num(r.floor_id);
    const packs = num(r.last_packs);
    if (!byFloor.has(fid)) byFloor.set(fid, { floor_id: fid, floor_name: floorName.get(fid) || '—', scanned: 0, to_go: 0 });
    if (today && num(r.count_id) === today.id) { byFloor.get(fid).scanned += packs; continue; }
    byFloor.get(fid).to_go += packs;
    const aid = num(r.article_id);
    if (!byArticle.has(aid)) byArticle.set(aid, { article_id: aid, article: r.article, to_go: 0 });
    byArticle.get(aid).to_go += packs;
  }
  const by_floor = [...byFloor.values()].sort((a, b) => String(a.floor_name).localeCompare(String(b.floor_name)));
  const sum = (k) => by_floor.reduce((n, f) => n + f[k], 0);
  return {
    scanned: sum('scanned'),
    to_go: sum('to_go'),
    by_operator: people.rows.map((r) => ({ operator: r.operator, scanned: num(r.scanned) })),
    by_floor,
    by_article: [...byArticle.values()].sort((a, b) => b.to_go - a.to_go || a.article.localeCompare(b.article)),
  };
}

// GET /api/station/counts/today -- today's count (null before the day's first
// scan) and what is left to find.
async function today(req, res, next) {
  try {
    const counts = await recentCounts(db);
    const progress = await progressOf(counts);
    res.json({
      today: counts.day,
      count: counts.today && { ...counts.today, scanned: progress.scanned },
      progress,
      last_finished: counts.latest,
    });
  } catch (err) { next(err); }
}

// POST /api/station/counts/today/scans { operator, floor_id, keys } -- a batch
// of scans into TODAY's count, created by the day's first scan. floor_id is
// where the scanner is. ONE SCAN PER PACK PER DAY -- the day's first scan
// stands:
//   counted          first scan today: the pack is now on this floor.
//                    moved_from names the floor of its last scan on an
//                    earlier day when that was another floor (null for a pack
//                    never scanned before -- it had no location).
//   already_counted  REJECTED: already scanned today. Nothing is written, on
//                    this floor or any other. counted_on names the floor
//                    today's scan was on. Re-sending a queued scan lands here
//                    too, harmlessly.
// A scan slower than this logs its timings (console.warn), so a stall can be
// read from the Vercel request logs: which step the time went into.
const SLOW_SCAN_MS = 3000;

async function scan(req, res, next) {
  const t0 = Date.now();
  try {
    const opErr = operatorError(req.body?.operator);
    if (opErr) return res.status(400).json({ message: opErr });
    const operator = normOperator(req.body.operator);
    const fieldsErr = scanFieldsError(req.body);
    if (fieldsErr) return res.status(400).json({ message: fieldsErr });
    const floorId = Number(req.body.floor_id);

    const floor = (await db.execute({ sql: 'SELECT name, is_active FROM floors WHERE id = ?', args: [floorId] })).rows[0];
    if (!floor) return res.status(400).json({ message: 'Floor not found' });
    if (!Number(floor.is_active)) return res.status(400).json({ message: `${floor.name} is no longer active — pick another floor` });

    // In the order sent, each key once.
    const keys = [...new Set(req.body.keys.map((k) => String(k).trim()))].map(Number);
    const marks = keys.map(() => '?').join(', ');

    // Timing marks for the slow-scan log. Over Turso HTTP the BEGIN -- and so
    // the wait for the write lock -- is paid by the tx's first statement.
    const tPre = Date.now();
    const tx = await db.transaction('write');
    const tOpen = Date.now();
    let tLock = tOpen;
    let tBody = tOpen;
    let count = null;
    let scanned = 0; // the day's total, this batch included
    let inserted = new Set();
    // The floor each pack was already counted on today, and the floor of its
    // last scan on an earlier day.
    const todayFloor = new Map();
    const earlierFloor = new Map();
    const firstScan = new Map(); // key -> the day's first scan: { scanned_at, scanned_by }
    try {
      // One clock for the whole batch, so a scan at midnight cannot straddle
      // two days.
      const day = await istToday(tx);
      tLock = Date.now();
      // UNIQUE (count_date): two PCs sending the day's first scans at once
      // share one row.
      const created = (await tx.execute({
        sql: `INSERT INTO stock_counts (count_date, started_by) VALUES (?, ?)
              ON CONFLICT (count_date) DO NOTHING RETURNING ${COUNT_COLS}`,
        args: [day, operator],
      })).rows[0];
      const countRow = created
        || (await tx.execute({ sql: `SELECT ${COUNT_COLS}, ${SCANNED_SQL} AS scanned FROM stock_counts c WHERE c.count_date = ?`, args: [day] })).rows[0];
      count = shapeCount(countRow);
      scanned = num(countRow.scanned);

      // Each pack as it stands: today's scan if it has one, and its last scan
      // on an earlier day. Scans only ever join today's count, so its newest
      // count id before today's is that earlier day -- one index step.
      const known = await tx.execute({
        sql: `SELECT k.label_key, b.article_id, b.pack_size,
                     t.floor_id AS today_floor_id, t.scanned_by, t.scanned_at,
                     p.count_id AS last_count_id, p.floor_id AS last_floor_id
                FROM label_keys k
                JOIN label_batches b ON b.id = k.batch_id
                LEFT JOIN stock_count_scans t ON t.count_id = ? AND t.label_key = k.label_key
                LEFT JOIN stock_count_scans p ON p.label_key = k.label_key AND p.count_id = (
                       SELECT MAX(s.count_id) FROM stock_count_scans s WHERE s.label_key = k.label_key AND s.count_id < ?)
               WHERE k.label_key IN (${marks})`,
        args: [count.id, count.id, ...keys],
      });
      const fresh = []; // the packs not scanned yet today
      for (const r of known.rows) {
        const key = Number(r.label_key);
        if (r.last_floor_id != null) earlierFloor.set(key, num(r.last_floor_id));
        if (r.today_floor_id != null) {
          todayFloor.set(key, num(r.today_floor_id));
          firstScan.set(key, { scanned_at: r.scanned_at, scanned_by: r.scanned_by });
        } else {
          fresh.push({
            key,
            article_id: num(r.article_id),
            pack_size: num(r.pack_size),
            last_count_id: r.last_count_id == null ? null : num(r.last_count_id),
            last_floor_id: r.last_floor_id == null ? null : num(r.last_floor_id),
          });
        }
      }

      if (fresh.length) {
        // The counts since the oldest of those last scans: a pack missed on any
        // of them was there all along (the gap rule).
        const before = fresh.filter((p) => p.last_count_id != null).map((p) => p.last_count_id);
        const countIds = before.length ? (await tx.execute({
          sql: 'SELECT id FROM stock_counts WHERE id > ? AND id < ?',
          args: [Math.min(...before), count.id],
        })).rows.map((r) => num(r.id)) : [];

        // The write lock is held, so nobody can have scanned these meanwhile.
        // One round trip: the scans, the day's total (118) and its summary (119).
        scanned += fresh.length;
        const [added] = await tx.batch([
          {
            sql: `INSERT INTO stock_count_scans (count_id, label_key, floor_id, scanned_by)
                  VALUES ${fresh.map(() => '(?, ?, ?, ?)').join(', ')}
                  RETURNING label_key, scanned_at, scanned_by`,
            args: fresh.flatMap((p) => [count.id, p.key, floorId, operator]),
          },
          { sql: 'UPDATE stock_counts SET scanned = ? WHERE id = ?', args: [scanned, count.id] },
          ...summaryStatements({ countId: count.id, floorId, operator, packs: fresh, countIds }),
        ]);
        inserted = new Set(added.rows.map((r) => Number(r.label_key)));
        for (const r of added.rows) firstScan.set(Number(r.label_key), { scanned_at: r.scanned_at, scanned_by: r.scanned_by });
      }

      if (created && !inserted.size) {
        // Only unknown keys: no count for the day. An empty finished day would
        // mark every pack Out.
        tBody = Date.now();
        await tx.rollback();
        count = null;
        scanned = 0;
      } else {
        if (created) {
          await logAction({
            client: tx,
            userId: req.user.id,
            actionType: 'STOCK_COUNT_START',
            description: `${operator} started the stock count for ${day} (the day's first scan, on ${floor.name})`,
            entityType: 'stock_count',
            entityId: count.id,
          });
        }
        tBody = Date.now();
        await tx.commit();
      }
    } catch (e) {
      await tx.rollback();
      throw e;
    }
    const tCommit = Date.now();

    const [packs, floors] = await Promise.all([
      db.execute({ sql: `SELECT k.label_key, ${PACK_COLS} FROM label_keys x ${PACK_JOINS('x.label_key')} WHERE x.label_key IN (${marks})`, args: keys }),
      db.execute('SELECT id, name FROM floors'),
    ]);
    const floorName = new Map(floors.rows.map((f) => [num(f.id), f.name]));
    const nameOf = (id) => (id == null ? null : floorName.get(id) || null);
    const byKey = new Map(packs.rows.map((r) => [Number(r.label_key), shapePack(r)]));
    const results = keys.map((key) => {
      const pack = byKey.get(key);
      if (!pack) return { key: String(key), status: 'unknown' };
      // When and by whom: this scan's for a pack counted now, the day's FIRST
      // scan's for a repeat -- so a second person learns who got there first.
      const first = firstScan.get(key) || {};
      const who = { scanned_at: first.scanned_at ?? null, scanned_by: first.scanned_by ?? null };
      if (!inserted.has(key)) {
        return { key: String(key), status: 'already_counted', pack, counted_on: nameOf(todayFloor.get(key)), ...who };
      }
      const was = earlierFloor.get(key);
      return {
        key: String(key),
        status: 'counted',
        pack,
        moved_from: was != null && was !== floorId ? nameOf(was) : null,
        ...who,
      };
    });
    const tAfter = Date.now();
    if (tAfter - t0 > SLOW_SCAN_MS) {
      console.warn('[station scan] slow', {
        total: tAfter - t0,
        pre: tPre - t0,
        open: tOpen - tPre,
        lock: tLock - tOpen,
        body: tBody - tLock,
        commit: tCommit - tBody,
        after: tAfter - tCommit,
        keys: keys.length,
        operator,
      });
    }
    res.json({ results, scanned, floor: { id: floorId, name: floor.name }, count });
  } catch (err) { next(err); }
}

module.exports = { today, scan };
