// A day's stock, saved (migration 119): stock_daily and stock_count_people.
//
// Both are SUMMARIES of stock_count_scans, kept so that a page reads a few
// hundred rows instead of every scan. This is the one exception to "derive it at
// read time", and it holds because of three things:
//   - scans only ever join TODAY's count, in one write transaction that moves
//     the summary on with them (summaryStatements), so the two cannot part
//   - a pack's article and size are fixed once its keys exist
//   - the scans stay, so rebuild() can always make the summary again, and
//     differences() says whether it still agrees with them
//
// Days go by count id, not by date: a count is only ever created for today, so
// ids rise with their dates.
//
//   held_*  in stock on the day, by the gap rule (stockCount.service.js): seen
//           on or before it AND on or after it, on the floor of the first scan
//           on or after it
//   last_*  the packs whose most recent scan was that day, on that floor

const { IST_TODAY } = require('./stockCount.service');

const WRITE_ROWS = 500; // rows per INSERT, well inside SQLite's parameter limit

// What these newly counted packs change, as statements for the scan's own
// transaction. countId is today's count and floorId the floor they were scanned
// on; each pack is { article_id, pack_size, last_count_id, last_floor_id }, the
// last two being its scan before today (null for a first-ever scan); countIds
// are the counts between the oldest of those and today, where a pack may have
// been missed.
function summaryStatements({ countId, floorId, operator, packs, countIds }) {
  if (!packs.length) return [];
  const rows = new Map();
  const add = (count, floor, pack, held, last) => {
    const k = `${count}:${floor}:${pack.article_id}`;
    if (!rows.has(k)) rows.set(k, [count, floor, pack.article_id, 0, 0, 0, 0]);
    const r = rows.get(k);
    r[3] += held;
    r[4] += held * pack.pack_size;
    r[5] += last;
    r[6] += last * pack.pack_size;
  };
  for (const p of packs) {
    add(countId, floorId, p, 1, 1);
    if (p.last_count_id == null) continue;
    add(p.last_count_id, p.last_floor_id, p, 0, -1);
    // Missed on these days, so it was there all along -- where it is now.
    for (const id of countIds) if (id > p.last_count_id && id < countId) add(id, floorId, p, 1, 0);
  }

  const all = [...rows.values()];
  const out = [];
  for (let i = 0; i < all.length; i += WRITE_ROWS) {
    const chunk = all.slice(i, i + WRITE_ROWS);
    out.push({
      sql: `INSERT INTO stock_daily (count_id, floor_id, article_id, held_packs, held_qty, last_packs, last_qty)
            VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
            ON CONFLICT (count_id, floor_id, article_id) DO UPDATE SET
              held_packs = held_packs + excluded.held_packs, held_qty = held_qty + excluded.held_qty,
              last_packs = last_packs + excluded.last_packs, last_qty = last_qty + excluded.last_qty`,
      args: chunk.flat(),
    });
  }
  out.push({
    sql: `INSERT INTO stock_count_people (count_id, operator, scanned) VALUES (?, ?, ?)
          ON CONFLICT (count_id, operator) DO UPDATE SET scanned = scanned + excluded.scanned`,
    args: [countId, operator, packs.length],
  });
  return out;
}

const num = (v) => (v == null ? 0 : Number(v));

// The days every live figure comes from, in one read:
//   day     today's date, IST
//   today   today's count, or null before its first scan
//   latest  the newest FINISHED count -- what today is checked against
//   before  the finished count before that one
async function recentCounts(client) {
  const { rows } = await client.execute(
    `SELECT ${IST_TODAY} AS today, c.*, (c.count_date < ${IST_TODAY}) AS finished
       FROM (SELECT 1) LEFT JOIN (
         SELECT id, count_date, started_by, started_at FROM stock_counts ORDER BY id DESC LIMIT 3) c
      ORDER BY c.id DESC`);
  const counts = rows.filter((r) => r.id != null).map((r) => ({
    id: num(r.id), count_date: r.count_date, started_by: r.started_by, started_at: r.started_at, finished: !!num(r.finished),
  }));
  const shape = ({ finished: _f, ...c }) => c;
  const done = counts.filter((c) => c.finished).map(shape);
  const now = counts.find((c) => !c.finished);
  return { day: rows[0].today, today: now ? shape(now) : null, latest: done[0] || null, before: done[1] || null };
}

// Stock as it is now, per article and floor -- two or three days' rows:
//   packs, qty          last scanned on the latest finished count or today, so
//                       In Stock
//   out_packs, out_qty  last scanned on the count before that: they went Out on
//                       the last count
// scanned_today is the day's total so far.
async function liveStock(client, { today, latest, before }) {
  const from = (before || latest || today)?.id;
  const byPlace = new Map();
  let scannedToday = 0;
  if (from != null) {
    const { rows } = await client.execute({
      sql: 'SELECT count_id, floor_id, article_id, last_packs, last_qty FROM stock_daily WHERE count_id >= ? AND last_packs <> 0',
      args: [from],
    });
    for (const r of rows) {
      const k = `${r.article_id}:${r.floor_id}`;
      if (!byPlace.has(k)) {
        byPlace.set(k, { article_id: num(r.article_id), floor_id: num(r.floor_id), packs: 0, qty: 0, out_packs: 0, out_qty: 0 });
      }
      const p = byPlace.get(k);
      const inStock = !latest || num(r.count_id) >= latest.id;
      p[inStock ? 'packs' : 'out_packs'] += num(r.last_packs);
      p[inStock ? 'qty' : 'out_qty'] += num(r.last_qty);
      if (today && num(r.count_id) === today.id) scannedToday += num(r.last_packs);
    }
  }
  return { rows: [...byPlace.values()], scanned_today: today ? scannedToday : null };
}

// Stock held on one finished count, by the gap rule, per article and floor.
async function stockOn(client, countId) {
  const { rows } = await client.execute({
    sql: 'SELECT floor_id, article_id, held_packs AS packs, held_qty AS qty FROM stock_daily WHERE count_id = ? AND held_packs <> 0',
    args: [countId],
  });
  return rows.map((r) => ({ article_id: num(r.article_id), floor_id: num(r.floor_id), packs: num(r.packs), qty: num(r.qty) }));
}

// The summary worked out from the scans. Each scan holds its pack on its own day
// and on every count day since the pack's scan before it -- all on this scan's
// floor -- and is the pack's last scan when none follows.
const DAILY_FROM_SCANS = `
  WITH s AS (
    SELECT label_key, count_id, floor_id,
           LAG(count_id)  OVER (PARTITION BY label_key ORDER BY count_id) AS prev_id,
           LEAD(count_id) OVER (PARTITION BY label_key ORDER BY count_id) AS next_id
      FROM stock_count_scans
  )
  SELECT c.id AS count_id, s.floor_id, b.article_id,
         COUNT(*) AS held_packs, SUM(b.pack_size) AS held_qty,
         SUM(c.id = s.count_id AND s.next_id IS NULL) AS last_packs,
         SUM(CASE WHEN c.id = s.count_id AND s.next_id IS NULL THEN b.pack_size ELSE 0 END) AS last_qty
    FROM s
    CROSS JOIN stock_counts c  ON c.id <= s.count_id AND c.id > COALESCE(s.prev_id, s.count_id - 1)
    CROSS JOIN label_keys k    ON k.label_key = s.label_key
    CROSS JOIN label_batches b ON b.id = k.batch_id
   GROUP BY c.id, s.floor_id, b.article_id`;

const PEOPLE_FROM_SCANS = `
  SELECT count_id, scanned_by AS operator, COUNT(*) AS scanned
    FROM stock_count_scans GROUP BY count_id, scanned_by`;

// Makes both tables again from the scans, in one write transaction: a scan sent
// meanwhile waits its turn, then moves the new summary on.
async function rebuild(client) {
  await client.batch([
    'DELETE FROM stock_daily',
    `INSERT INTO stock_daily (count_id, floor_id, article_id, held_packs, held_qty, last_packs, last_qty) ${DAILY_FROM_SCANS}`,
    'DELETE FROM stock_count_people',
    `INSERT INTO stock_count_people (count_id, operator, scanned) ${PEOPLE_FROM_SCANS}`,
  ], 'write');
}

// Every figure where the summary and the scans disagree: [] when all is well.
// A row of zeros (every pack moved on) is the same as no row.
async function differences(client) {
  const [daily, dailyRule, people, peopleRule, totals] = await client.batch([
    'SELECT count_id, floor_id, article_id, held_packs, held_qty, last_packs, last_qty FROM stock_daily',
    DAILY_FROM_SCANS,
    'SELECT count_id, operator, scanned FROM stock_count_people',
    PEOPLE_FROM_SCANS,
    `SELECT c.id AS count_id, c.scanned, (SELECT COUNT(*) FROM stock_count_scans s WHERE s.count_id = c.id) AS scans
       FROM stock_counts c WHERE c.scanned IS NOT NULL`,
  ], 'read');

  const out = [];
  const compare = (table, keys, figures, saved, rule) => {
    const index = (rows) => new Map(rows
      .map((r) => [keys.map((k) => r[k]).join(':'), figures.map((f) => Number(r[f])).join(' ')])
      .filter(([, v]) => /[^0 ]/.test(v)));
    const a = index(saved.rows);
    const b = index(rule.rows);
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(k) !== b.get(k)) out.push({ table, key: k, saved: a.get(k) ?? null, scans: b.get(k) ?? null });
    }
  };
  compare('stock_daily', ['count_id', 'floor_id', 'article_id'],
    ['held_packs', 'held_qty', 'last_packs', 'last_qty'], daily, dailyRule);
  compare('stock_count_people', ['count_id', 'operator'], ['scanned'], people, peopleRule);
  for (const r of totals.rows) {
    if (Number(r.scanned) !== Number(r.scans)) {
      out.push({ table: 'stock_counts', key: String(r.count_id), saved: String(r.scanned), scans: String(r.scans) });
    }
  }
  return out;
}

module.exports = { summaryStatements, recentCounts, liveStock, stockOn, rebuild, differences };
