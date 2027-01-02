const db = require('../config/db');
const { logAction } = require('../services/auditLog.service');
const { isValidDateString } = require('../utils/dateValidation');
const { normOperator, operatorError, scanFieldsError } = require('../services/barcodeStation.service');
const {
  STATUS, IST_DATE, IST_TODAY, LIVE_CTES, HELD_ON_DAY_CTES,
} = require('../services/stockCount.service');
const { RATE_IN_FORCE } = require('../services/stockRates.service');
const { summaryStatements } = require('../services/stockDaily.service');

// Daily stock counts -- Barcode Station phase 2 (migrations 102, 103).
//
// THE COUNT IS THE IST DAY (103). Nobody starts or closes a count: the day's
// first scan creates its row, every scan that day joins it, and midnight IST
// finishes it. Every day with a scan is a full count.
//
// Two halves, two routers:
//   /api/station/counts/today...  the public station (station.routes.js,
//                           stationAuth): today's progress, and sending scans.
//                           The person at the PC is the typed `operator`, the
//                           audit user the barcode-station system user.
//   /api/stock/...          the portal (stockReports.routes.js, auth): Current
//                           stock for the Current Stock page, the Stock value
//                           tab for the Stock Value page (rupees for
//                           Admin/Owner only), sticker keys for Admin/Owner.
//
// The status rules -- In Stock, Out, Not yet counted, held on a past day --
// live in SQL in stockCount.service.js. Nothing here stores a status.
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

const parseId = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
const num = (v) => (v == null ? 0 : Number(v));

function buildPagination(query) {
  const rawPage = query.page;
  const rawSize = query.page_size;
  if (rawSize === 'all' || (rawPage == null && rawSize == null)) return { paginated: false };
  const page = Math.max(1, parseInt(rawPage, 10) || 1);
  const allowed = [10, 25, 50, 100];
  const requested = parseInt(rawSize, 10);
  const page_size = allowed.includes(requested) ? requested : 25;
  return { paginated: true, page, page_size, offset: (page - 1) * page_size };
}
const limitSql = (pag) => (pag.paginated ? `LIMIT ${pag.page_size} OFFSET ${pag.offset}` : '');
const envelope = (rows, total, pag) => ({
  rows, total, page: pag.paginated ? pag.page : 1, page_size: pag.paginated ? pag.page_size : rows.length,
});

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
  ...(r.seen_floor_id !== undefined && {
    seen_floor_id: r.seen_floor_id == null ? null : num(r.seen_floor_id),
    seen_floor_name: r.seen_floor_name ?? null,
  }),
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

// The newest finished day's count, or null before Day 1 has finished.
async function lastFinished() {
  const { rows } = await db.execute(
    `SELECT ${COUNT_COLS}, ${SCANNED_SQL} AS scanned
       FROM stock_counts c WHERE c.count_date < ${IST_TODAY} ORDER BY c.count_date DESC LIMIT 1`
  );
  return rows.length ? { ...shapeCount(rows[0]), scanned: num(rows[0].scanned) } : null;
}

// The finished day as the responses give it: its total is only for lastDayPacks.
const withoutTotal = (count) => {
  if (!count) return null;
  const { scanned: _scanned, ...rest } = count;
  return rest;
};

// Today's count and how many packs it has so far, or null before the day's
// first scan.
async function todayCount() {
  const { rows } = await db.execute(
    `SELECT ${COUNT_COLS}, ${SCANNED_SQL} AS scanned
       FROM stock_counts c WHERE c.count_date = ${IST_TODAY}`
  );
  return rows.length ? { ...shapeCount(rows[0]), scanned: num(rows[0].scanned) } : null;
}

// ===========================================================================
// STATION (stationAuth)
// ===========================================================================

// The last finished day's packs: label_key -> { article_id, floor_id }, kept in
// this process so that only the first progress request reads them. They cannot
// change under us -- scans only ever join TODAY's count, and a batch is locked
// once its keys exist, so a key's article is fixed. `scanned` is checked too, in
// case a scan sent at midnight landed in the day just as it was first read.
let lastDay = null; // { id, scanned, packs }

async function lastDayPacks(last) {
  if (!last) return new Map();
  if (lastDay && lastDay.id === last.id && lastDay.scanned === last.scanned) return lastDay.packs;
  const { rows } = await db.execute({
    sql: `SELECT s.label_key, s.floor_id, b.article_id
            FROM stock_count_scans s
            JOIN label_keys k    ON k.label_key = s.label_key
            JOIN label_batches b ON b.id = k.batch_id
           WHERE s.count_id = ?`,
    args: [last.id],
  });
  const packs = new Map(rows.map((r) => [num(r.label_key), { article_id: num(r.article_id), floor_id: num(r.floor_id) }]));
  lastDay = { id: last.id, scanned: last.scanned, packs };
  return packs;
}

// What is left to find today. Expected = every key In Stock on the last
// finished day, on the floor it was last seen on -- today's floor once it is
// found. A sticker never scanned is NOT expected (client, 2026-12-16: it counts
// only from its first scan), and neither is a pack that was Out -- if either
// turns up it is simply counted in `scanned`, and the expected figure does not
// move, so the station cannot tell it was Out.
//
// "In Stock on the last finished day" is exactly "scanned on the last finished
// day" (kstate: last sighting >= the latest finished seq), so the expected set
// is that ONE day's scans, never a walk of every sighting through STATE_CTES.
// That walk cost ~1.3 s of database time per call by 2026-12-18, and seven
// phones polling it kept scan writes waiting 16-63 s for the write lock.
//
// Turso bills every row read, and a phone asks for this every minute while it
// scans. So the last day is remembered (lastDayPacks), today's scans are read
// ONCE, and every figure below is added up here from those two -- where five
// queries used to read the same scans over and over, 80k rows a request. Pinned
// against the STATE_CTES form by "progress matches the full state rules" in
// tests/stockCount.test.js.
//
// countId is today's count, or null before the day's first scan; last is the
// latest finished count (lastFinished), or null before Day 1 has finished
// (nothing is expected then).
async function progressOf(countId, last) {
  const [expectedPacks, todays, floors, articleRows] = await Promise.all([
    lastDayPacks(last),
    countId == null ? { rows: [] } : db.execute({
      sql: 'SELECT label_key, floor_id, scanned_by FROM stock_count_scans WHERE count_id = ?',
      args: [countId],
    }),
    db.execute('SELECT id, name FROM floors'),
    db.execute(`SELECT prm.id, ${ARTICLE_LABEL_SQL('prm')} AS label FROM packaging_raw_materials prm`),
  ]);

  const todayFloor = new Map(); // label_key -> the floor it was scanned on today
  const operators = new Map();
  const floorName = new Map(floors.rows.map((f) => [num(f.id), f.name]));
  const byFloor = new Map();
  // Every expected pack has been scanned before, so every row is a real floor.
  const floorRow = (fid) => {
    if (!byFloor.has(fid)) {
      byFloor.set(fid, {
        floor_id: fid, floor_name: floorName.get(fid) || '—', expected: 0, found: 0, scanned_here: 0,
      });
    }
    return byFloor.get(fid);
  };
  for (const r of todays.rows) {
    const fid = num(r.floor_id);
    todayFloor.set(num(r.label_key), fid);
    floorRow(fid).scanned_here += 1;
    // Who scanned how many today. The day's total spans every person and
    // device, so each operator sees their own share of it.
    operators.set(r.scanned_by, (operators.get(r.scanned_by) || 0) + 1);
  }

  const articleLabel = new Map(articleRows.rows.map((r) => [num(r.id), r.label]));
  const byArticle = new Map();
  for (const [key, pack] of expectedPacks) {
    const foundOn = todayFloor.get(key);
    const found = foundOn === undefined ? 0 : 1;
    const f = floorRow(found ? foundOn : pack.floor_id);
    f.expected += 1;
    f.found += found;
    if (!byArticle.has(pack.article_id)) {
      byArticle.set(pack.article_id, {
        article_id: pack.article_id, article: articleLabel.get(pack.article_id), expected: 0, found: 0,
      });
    }
    const a = byArticle.get(pack.article_id);
    a.expected += 1;
    a.found += found;
  }

  // Floors by name.
  const floorsOut = [...byFloor.values()]
    .map((f) => ({ ...f, to_go: f.expected - f.found }))
    .sort((a, b) => String(a.floor_name).localeCompare(String(b.floor_name)));
  const articles = [...byArticle.values()]
    .map((a) => ({ ...a, to_go: a.expected - a.found }))
    .sort((a, b) => b.to_go - a.to_go || a.article.localeCompare(b.article));
  const expected = floorsOut.reduce((n, f) => n + f.expected, 0);
  const found = floorsOut.reduce((n, f) => n + f.found, 0);
  return {
    scanned: todays.rows.length,
    // Most first, then by name in SQLite's (byte) order, as it always was.
    by_operator: [...operators].map(([operator, scanned]) => ({ operator, scanned }))
      .sort((a, b) => b.scanned - a.scanned || (a.operator < b.operator ? -1 : 1)),
    expected,
    found,
    to_go: expected - found,
    by_floor: floorsOut,
    by_article: articles,
  };
}

// GET /api/station/counts/today -- today's count (null before the day's first
// scan) and what is left to find.
async function today(req, res, next) {
  try {
    const [day, count, last] = await Promise.all([istToday(), todayCount(), lastFinished()]);
    const progress = await progressOf(count ? count.id : null, last);
    res.json({
      today: day,
      // The scans just read are the truth, should the running total ever differ.
      count: count && { ...count, scanned: progress.scanned },
      progress,
      last_finished: withoutTotal(last),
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

// ===========================================================================
// PORTAL -- Current Stock and Stock Value pages (no keys)
// ===========================================================================

// The floor a pack counts on in the stock reports: where it was last seen.
// NULL for a pack never counted -- it has no location until its first scan.
const STOCK_FLOOR = 'st.seen_floor_id';

// "Went Out on the last count": last seen on the day before the latest
// finished day, so Out on that day itself.
const OUT_LAST = `(st.status = '${STATUS.OUT}' AND st.last_seq = (SELECT seq FROM latest) - 1)`;

// ?vendor_id&floor_id, shared by /summary and the Admin sticker list so the
// download matches the page. Returns { conditions, args } or { error }.
function stockFilters(q) {
  const conditions = [];
  const args = [];
  for (const [param, col] of [['vendor_id', 'st.outbound_vendor_id'], ['floor_id', STOCK_FLOOR]]) {
    if (q[param] == null || q[param] === '') continue;
    const n = parseId(q[param]);
    if (n == null) return { error: `${param} must be a number` };
    conditions.push(`${col} = ?`);
    args.push(n);
  }
  return { conditions, args };
}

// GET /api/stock/summary?vendor_id&floor_id -- stock per article and floor.
// A pack sits on the floor it was last seen on. A sticker never scanned is in
// no figure (client, 2026-12-16): it counts only from its first scan, so every
// row has a floor. In Stock already includes packs scanned today. "Out on the
// last count" is the latest FINISHED day's Out.
async function summary(req, res, next) {
  try {
    const { conditions, args, error } = stockFilters(req.query || {});
    if (error) return res.status(400).json({ message: error });
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const outLast = OUT_LAST;

    const [{ rows }, latest, todays] = await Promise.all([
      db.execute({
        sql: `WITH ${LIVE_CTES}
              SELECT st.article_id, prm.category, prm.item_name, NULLIF(prm.variant, '') AS variant, prm.unit_metric,
                     ${STOCK_FLOOR} AS floor_id, f.name AS floor_name,
                     SUM(st.status = '${STATUS.IN_STOCK}') AS in_stock_packs,
                     SUM(CASE WHEN st.status = '${STATUS.IN_STOCK}' THEN st.pack_size ELSE 0 END) AS in_stock_pcs,
                     SUM(${outLast}) AS out_last_packs,
                     SUM(CASE WHEN ${outLast} THEN st.pack_size ELSE 0 END) AS out_last_pcs
                FROM kstate st
                JOIN packaging_raw_materials prm ON prm.id = st.article_id
                LEFT JOIN floors f ON f.id = ${STOCK_FLOOR}
                ${where}
               GROUP BY st.article_id, ${STOCK_FLOOR}
              HAVING SUM(st.status = '${STATUS.IN_STOCK}') + SUM(${outLast}) > 0
               ORDER BY prm.category COLLATE NOCASE, prm.item_name COLLATE NOCASE, prm.variant COLLATE NOCASE, f.name COLLATE NOCASE`,
        args,
      }),
      lastFinished(),
      todayCount(),
    ]);

    const shaped = rows.map((r) => ({
      article_id: num(r.article_id),
      category: r.category,
      item_name: r.item_name,
      variant: r.variant,
      unit_metric: r.unit_metric,
      floor_id: r.floor_id == null ? null : num(r.floor_id),
      floor_name: r.floor_name ?? null,
      in_stock_packs: num(r.in_stock_packs),
      in_stock_pcs: num(r.in_stock_pcs),
      out_last_packs: num(r.out_last_packs),
      out_last_pcs: num(r.out_last_pcs),
    }));
    const sum = (k) => shaped.reduce((n, r) => n + r[k], 0);
    res.json({
      rows: shaped,
      total: shaped.length,
      page: 1,
      page_size: shaped.length,
      totals: {
        in_stock_packs: sum('in_stock_packs'),
        in_stock_pcs: sum('in_stock_pcs'),
        out_last_packs: sum('out_last_packs'),
        out_last_pcs: sum('out_last_pcs'),
      },
      latest_count: withoutTotal(latest),
      today: todays,
    });
  } catch (err) { next(err); }
}

// ===========================================================================
// PORTAL -- the Admin sticker list, and the Stock value tab
// ===========================================================================

// GET /api/stock/keys?vendor_id&floor_id -- ADMIN/OWNER: the packs behind the
// Current stock figures, one row per sticker WITH its key -- In stock (today's
// scans included) and Went Out on the last count, never a sticker not yet
// scanned -- for the page's XLSX download. Same filters and floor rule as /summary, so each
// summary figure is the count of its rows here.
async function stickerList(req, res, next) {
  try {
    const { conditions, args, error } = stockFilters(req.query || {});
    if (error) return res.status(400).json({ message: error });
    const pag = buildPagination(req.query || {});
    const where = [
      `(st.status = '${STATUS.IN_STOCK}' OR ${OUT_LAST})`,
      ...conditions,
    ].join(' AND ');
    const from = `FROM kstate st ${PACK_JOINS('st.label_key')}
                  LEFT JOIN floors xf ON xf.id = st.seen_floor_id
                  LEFT JOIN days ld ON ld.seq = st.last_seq
                  LEFT JOIN cc od ON st.status = '${STATUS.OUT}' AND od.seq = st.last_seq + 1
                 WHERE ${where}`;
    const [{ rows }, total] = await Promise.all([
      db.execute({
        sql: `WITH ${LIVE_CTES}
              SELECT st.label_key, st.status, st.article_id, ${STOCK_FLOOR} AS floor_id, ${PACK_COLS},
                     st.seen_floor_id, xf.name AS seen_floor_name,
                     (SELECT MIN(c.count_date) FROM stock_count_scans s JOIN stock_counts c ON c.id = s.count_id
                       WHERE s.label_key = st.label_key) AS first_seen,
                     ld.count_date AS last_seen, od.count_date AS out_on,
                     ${IST_DATE('b.generated_at')} AS stickered_on
                ${from}
               ORDER BY prm.category COLLATE NOCASE, prm.item_name COLLATE NOCASE, prm.variant COLLATE NOCASE,
                        xf.name COLLATE NOCASE, k.batch_id, k.label_no
               ${limitSql(pag)}`,
        args,
      }),
      db.execute({ sql: `WITH ${LIVE_CTES} SELECT COUNT(*) AS n ${from}`, args }),
    ]);
    res.json(envelope(rows.map((r) => {
      const pack = shapePack(r);
      return {
        label_key: num(r.label_key),
        status: r.status,
        article_id: num(r.article_id),
        floor_id: r.floor_id == null ? null : num(r.floor_id),
        ...pack,
        first_seen: r.first_seen ?? null,
        last_seen: r.last_seen ?? null,
        out_on: r.out_on ?? null,
        stickered_on: r.stickered_on ?? null,
      };
    }), num(total.rows[0].n), pag));
  } catch (err) { next(err); }
}

// GET /api/stock/value?date= -- the Stock value tab: stock per warehouse and
// per article, live or on any past count day (109, client 2026-12-16). Anyone
// given the Stock Value page (2026-12-20) sees packs and quantity; RUPEES --
// the rates, each row's value and every total -- go to Admin/Owner alone, and
// are not even sent to anyone else.
//
// Which packs: with no date (or today's), the live In Stock -- the latest
// finished day plus today's scans, never a sticker not yet scanned -- each on
// the floor it was last seen on. With a past date D, the packs HELD on D
// (HELD_ON_DAY_CTES, the gap rule, client 2026-12-20): seen on or before D and
// on or after D, so a pack the scanner missed on D still counts on D -- on the
// floor where it turned up next. A past day's figures therefore rise when a
// missed pack turns up later.
//
// Where: floor -> floors.warehouse_id -> warehouses. A floor still without a
// warehouse groups as warehouse null ("No warehouse"), never silently dropped.
//
// Worth: today's price, not the cost -- the rate card's rate in force on the
// day (RATE_IN_FORCE), rupees per the article's own unit, times the pieces
// (pack_size summed). An article with no rate yet keeps its packs and quantity
// but has no value, and is counted in missing_rate so the page can say so.
// NOTHING IS ROUNDED (client, 2026-12-22): a row's value is pieces x the full
// rate, and the warehouse and grand totals add the exact row values -- only
// the page shows paise. `exact` is not a rounding to paise: it keeps the 15
// significant digits a double holds and drops the binary noise past them, so
// 5 x 12.345 is 61.725, not 61.724999999999994.
//
// `days`: every finished count day, newest first -- the tab's day picker.
const exact = (n) => Number(n.toPrecision(15));

async function stockValue(req, res, next) {
  try {
    const today = await istToday();
    const raw = req.query?.date == null ? '' : String(req.query.date).trim();
    const date = raw || today;
    if (!isValidDateString(date)) return res.status(400).json({ message: 'date must be a valid date (YYYY-MM-DD)' });
    if (date > today) return res.status(400).json({ message: 'date cannot be in the future' });
    const live = date === today;
    if (!live) {
      const { rows } = await db.execute({ sql: 'SELECT 1 FROM stock_counts WHERE count_date = ?', args: [date] });
      if (!rows.length) return res.status(400).json({ message: 'No count on that day' });
    }

    const packs = live
      ? `WITH ${LIVE_CTES},
         packs AS (SELECT st.article_id, st.pack_size, st.seen_floor_id AS floor_id
                     FROM kstate st WHERE st.status = '${STATUS.IN_STOCK}')`
      : `WITH ${HELD_ON_DAY_CTES}`;
    const [{ rows }, dayRows] = await Promise.all([
      db.execute({
        sql: `${packs},
              g AS (
                SELECT f.warehouse_id, p.article_id, COUNT(*) AS packs, SUM(p.pack_size) AS qty
                  FROM packs p LEFT JOIN floors f ON f.id = p.floor_id
                 GROUP BY f.warehouse_id, p.article_id)
              SELECT g.warehouse_id, w.name AS warehouse_name, g.article_id,
                     prm.category, prm.item_name, NULLIF(prm.variant, '') AS variant, prm.unit_metric,
                     g.packs, g.qty, r.rate, r.effective_date AS rate_date
                FROM g
                JOIN packaging_raw_materials prm ON prm.id = g.article_id
                LEFT JOIN warehouses w ON w.id = g.warehouse_id
                LEFT JOIN article_rates r ON r.id = ${RATE_IN_FORCE('g.article_id', '?')}
               ORDER BY (g.warehouse_id IS NULL), w.name COLLATE NOCASE,
                        prm.category COLLATE NOCASE, prm.item_name COLLATE NOCASE, prm.variant COLLATE NOCASE`,
        args: live ? [date] : [date, date, date],
      }),
      db.execute(`SELECT count_date FROM stock_counts WHERE count_date < ${IST_TODAY} ORDER BY count_date DESC`),
    ]);
    const days = dayRows.rows.map((r) => r.count_date);

    const shaped = rows.map((r) => {
      const qty = num(r.qty);
      const rate = r.rate == null ? null : Number(r.rate);
      return {
        warehouse_id: r.warehouse_id == null ? null : num(r.warehouse_id),
        warehouse_name: r.warehouse_name ?? null,
        article_id: num(r.article_id),
        category: r.category,
        item_name: r.item_name,
        variant: r.variant,
        unit_metric: r.unit_metric,
        packs: num(r.packs),
        qty,
        rate,
        rate_date: r.rate_date ?? null,
        value: rate == null ? null : exact(qty * rate),
      };
    });

    const byWarehouse = new Map();
    const missing = new Set();
    let missingPacks = 0;
    for (const r of shaped) {
      const k = r.warehouse_id ?? 'none';
      if (!byWarehouse.has(k)) {
        byWarehouse.set(k, { warehouse_id: r.warehouse_id, warehouse_name: r.warehouse_name, packs: 0, value: 0, missing_rate_packs: 0 });
      }
      const w = byWarehouse.get(k);
      w.packs += r.packs;
      if (r.value == null) {
        w.missing_rate_packs += r.packs;
        missing.add(r.article_id);
        missingPacks += r.packs;
      } else {
        w.value = exact(w.value + r.value);
      }
    }
    const warehouses = [...byWarehouse.values()];
    const page = { total: shaped.length, page: 1, page_size: shaped.length };

    // Not Admin/Owner: packs and quantity only. No rate, no value, no totals
    // -- the warehouses list is there for the page's filter, names only.
    if (!req.user?.isAdmin) {
      return res.json({
        date,
        live,
        days,
        priced: false,
        rows: shaped.map(({ rate: _r, rate_date: _d, value: _v, ...rest }) => rest),
        ...page,
        warehouses: warehouses.map((w) => ({ warehouse_id: w.warehouse_id, warehouse_name: w.warehouse_name })),
      });
    }

    res.json({
      date,
      live,
      days,
      priced: true,
      rows: shaped,
      ...page,
      warehouses,
      totals: {
        packs: warehouses.reduce((n, w) => n + w.packs, 0),
        value: exact(warehouses.reduce((n, w) => n + w.value, 0)),
        missing_rate_articles: missing.size,
        missing_rate_packs: missingPacks,
        no_warehouse_packs: byWarehouse.get('none')?.packs || 0,
      },
    });
  } catch (err) { next(err); }
}

module.exports = {
  // station (stationAuth)
  today, scan,
  // portal: Current Stock (summary), Stock Value (stockValue -- rupees for
  // Admin/Owner only), Admin/Owner (stickerList)
  summary, stockValue, stickerList,
};
