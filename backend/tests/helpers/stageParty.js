// The Stage Party a test receipt at Processing, Stitching or Packing is booked
// under (115): a receipt there names who holds the goods, and that party must
// carry an Inc No code -- the Incoming No is a number in its book. One party per
// test file (jest gives each file its own module registry), made straight in the
// database because the suites that need it are not about the party master.
const { db } = require('./db');

let cached = null;

async function stageHolder() {
  if (cached) return cached;
  const letters = Array.from({ length: 4 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
  const name = `Holder ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const code = `Q${letters}`;
  const { rows } = await db.execute({
    sql: 'INSERT INTO stitching_parties (name, inc_code) VALUES (?, ?) RETURNING id',
    args: [name, code],
  });
  for (const stage of ['Processing', 'Stitching', 'Packing']) {
    await db.execute({
      sql: 'INSERT INTO stitching_party_uses (party_id, use_stage) VALUES (?, ?)',
      args: [rows[0].id, stage],
    });
  }
  cached = { id: Number(rows[0].id), name, code };
  return cached;
}

module.exports = { stageHolder };
