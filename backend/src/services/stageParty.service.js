// THE STAGE PARTY A RECEIPT IS BOOKED UNDER (115, the user 2026-12-23).
//
// A receipt at Processing, Stitching or Packing lands with a job-work party,
// and the Incoming No typed on it is a number in THAT party's book (VM-41 is
// Vicky Mhatre's 41st lot). So the party is asked on the receipt itself, and it
// must have an Inc No code: the number is the OG every later lot in the chain
// points at, and without a code it would print bare. A lot further down the
// chain may sit with a party that has no code -- it then shows the stage prefix
// (holderCodeSql) -- but the OG may not.
//
// Shared by the receipt form (outboundPOs.controller.js) and the Stage Party
// cell on the Stitching page (stitching.controller.js#setStage). The receipt
// checks are mirrored in frontend/src/pages/OutboundPOs/receiptFields.js --
// keep the messages verbatim.
const db = require('../config/db');
const { RATE_STAGES, noIncCodeMessage } = require('./stitching.service');

const RATE_STAGE_WORDS = `${RATE_STAGES.slice(0, -1).join(', ')} or ${RATE_STAGES[RATE_STAGES.length - 1]}`;

const MSG = {
  required: 'Stage Party is required',
  notFound: 'Stage Party not found',
  inactive: (name) => `${name} is no longer active — pick another party`,
  notHere: (name, stage) => `${name} does not work at ${stage}`,
  onlyAt: `A Stage Party applies only at ${RATE_STAGE_WORDS}`,
  locked: 'This lot has challans out of it — change its Stage Party on the Stitching page',
};

// The master row by name (unique, ignoring case), with its use tags.
async function findParty(name, client) {
  const executor = client || db;
  const { rows } = await executor.execute({
    sql: `SELECT p.id, p.name, p.inc_code, p.is_active,
                 (SELECT group_concat(u.use_stage, ',') FROM stitching_party_uses u
                   WHERE u.party_id = p.id) AS uses
            FROM stitching_parties p WHERE p.name = ? COLLATE NOCASE`,
    args: [name],
  });
  if (!rows.length) return null;
  const row = rows[0];
  return { ...row, uses: row.uses ? String(row.uses).split(',') : [] };
}

// A party picked anew for a lot at `stage` -- on a receipt, or as an origin
// lot's party on the Stitching page. `strict` adds what a dropdown already
// narrows to (active, tagged for the stage); the page's own cell has never
// checked those and still does not. Returns [canonicalName, error].
async function pickedPartyError(rawName, stage, { strict = true } = {}) {
  const name = rawName == null ? '' : String(rawName).trim();
  if (!name) return [null, MSG.required];
  const party = await findParty(name);
  if (!party) return [null, MSG.notFound];
  if (strict && !party.is_active) return [null, MSG.inactive(party.name)];
  if (strict && !party.uses.includes(stage)) return [null, MSG.notHere(party.name, stage)];
  if (!String(party.inc_code ?? '').trim()) return [null, noIncCodeMessage(party.name)];
  return [party.name, null];
}

module.exports = { MSG, RATE_STAGE_WORDS, findParty, pickedPartyError };
