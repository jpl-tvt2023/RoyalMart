// The saved daily stock (migration 119), made again from the scans.
//
//   npm run stock:check     -- read-only: does the summary agree with the scans?
//   npm run stock:rebuild   -- rebuilds it, then checks
//
// Uses TURSO_DATABASE_URL / TURSO_AUTH_TOKEN, like the app and migrate.js, and
// says which database it is on. Only stock_daily and stock_count_people are ever
// written, in one transaction; the scans never are.
//
// Run the rebuild once the code that keeps the summary is live (migration 119),
// and again after any spell back on older code, which does not keep it. Safe
// while people are scanning, as long as the live code keeps the summary.
require('dotenv').config({ quiet: true });
const { createClient } = require('@libsql/client');
const { rebuild, differences } = require('../src/services/stockDaily.service');

async function main() {
  const checkOnly = process.argv.includes('--check');
  const url = process.env.TURSO_DATABASE_URL;
  if (!url) throw new Error('TURSO_DATABASE_URL is not set');
  const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
  try {
    console.log(`Database: ${url.replace(/^\w+:\/\//, '').split(/[/?]/)[0] || url}`);
    if (!checkOnly) {
      await rebuild(db);
      console.log('Rebuilt from the scans.');
    }
    const diffs = await differences(db);
    if (!diffs.length) {
      console.log('The saved stock agrees with the scans.');
      return 0;
    }
    console.log(`${diffs.length} figure(s) disagree with the scans:`);
    for (const d of diffs.slice(0, 20)) console.log(`  ${d.table} ${d.key}: saved ${d.saved ?? 'nothing'}, scans ${d.scans ?? 'nothing'}`);
    return 1;
  } finally {
    db.close();
  }
}

main().then((code) => { process.exitCode = code; }, (err) => {
  console.error('Failed:', err.message);
  process.exitCode = 1;
});
