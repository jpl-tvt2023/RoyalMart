// Stage-wise fabric tracking: the stage chain, and everything derived from it.
//
// A "lot" is a quantity of material sitting at one processing stage. It enters
// the chain as an outbound PO receipt whose incoming-number prefix declares the
// stage it was bought at, then moves forward on challans until it reaches one of
// our warehouses, where it sits as finished stock, or leaves the business at
// Third Party.
//
// Both kinds of lot (a receipt at its entry stage, a stitching_entries row at a
// later stage) answer the same questions -- what stage, how much is left, what
// does it cost -- so those answers live here rather than in either controller.
//
// Nothing in this file is stored. Status and balance are derived at read time
// for the same reason outbound PO line status and `received` are: they depend on
// rows written by other endpoints, and a stored copy would need invalidating
// across every one of them.

// Listed in CHAIN ORDER, which STAGE_ORDER_SQL in the controller is generated
// from -- a plain alphabetical sort would read Packing, Processing, Stitching,
// Third Party, Warehouse and scramble the chain.
//
// Named for the WORK being done at the stage, not its result -- migration 087
// renamed Processed/Stitched/Packed. There is no Gray any more: fabric is never
// booked in raw, so a receipt starts at the first stage that actually works on it.
//
// Warehouse is where stock actually sits. It is ONE stage however many
// warehouses there are (migration 096): which warehouse a lot is in is data --
// the warehouses master, reached through the lot's incoming prefix -- so adding
// or renaming one changes nothing here. It was called Panchal, after the first
// warehouse, until a second one opened. Third Party is not a processing stage at
// all: it is the exit, where goods leave the business against an outbound bill.
const STAGES = ['Processing', 'Stitching', 'Packing', 'Warehouse', 'Third Party'];

// Where a lot at each stage may be sent. THE single source of truth: the
// destination chooser renders from it, create() validates the caller's target
// against it, can_forward is derived from it, and the party master's use tags
// are its distinct values.
//
// The chain used to be a strict line, which is why the target was always
// nextStage(parent.stage) and the user never picked one. It branches now --
// finished goods can skip a stage, go to the warehouse, or be sold straight out
// -- and a single next-stage function cannot express that.
//
// Two stages lead nowhere, for different reasons. A warehouse is where stock
// sits: what arrives there leaves by being closed, not forwarded. Third Party is
// the exit: the goods are gone. Selling stock out of a warehouse later is a real
// possibility the user considered and declined for now -- when they want it, it
// is 'Third Party' added to the Warehouse array and nothing else. Moving stock
// from one warehouse to another was declined too (096), and is NOT that simple:
// it is a move within one stage, which this graph has no way to say.
const DESTINATIONS = {
  Processing: ['Stitching', 'Packing', 'Warehouse', 'Third Party'],
  Stitching: ['Packing', 'Warehouse', 'Third Party'],
  Packing: ['Warehouse', 'Third Party'],
  Warehouse: [],
  'Third Party': [],
};

// The stage material physically LEAVES the business at. It takes no incoming
// number (nothing arrives), carries an outbound bill number instead, and can
// never be forwarded out of.
const EXIT_STAGE = 'Third Party';

// The stage finished goods sit at as stock, and the only one where closing means
// anything. Packing held this role until Panchal existed -- migration 070 gave it
// an In Stock status precisely because the chain had nowhere else to end -- and
// Panchal held it until 096 made every warehouse a row under this one stage.
//
// A lot here always names its warehouse: a challan or receipt into this stage
// must say which one (warehouse_id), and the warehouse's own prefix is what it
// is numbered under.
const STOCK_STAGE = 'Warehouse';

// What to CALL a lot's stage: the warehouse's own name at the warehouse stage
// ("Panchal", not "Warehouse"), the stage itself everywhere else. The stored
// value stays the role so every rule keyed on it holds for every warehouse.
// Twin in frontend/src/utils/stitching.js.
const stageLabel = (stage, warehouseName) => (stage === STOCK_STAGE && warehouseName ? warehouseName : stage);

// Half a paisa, half a millimetre, half a piece. Quantities and rates round-trip
// through SQLite REAL, so exact comparisons would call 100 and 99.99999999
// different lots.
// RATE_EPSILON in outboundPOFlags.js is finer (0.0005): line and billed
// rates are quoted to 3 decimal places.
const EPSILON = 0.005;

const STATUS = {
  PENDING: 'Pending',
  PARTIAL: 'Partial',
  FORWARDED: 'Forwarded',
  IN_STOCK: 'In Stock',
  CLOSED: 'Closed',
  // Terminal. The goods left the business against an outbound bill, so there is
  // no balance to draw down and nothing left to decide.
  SOLD: 'Sold',
};

// Outstanding work: a lot still holding quantity at its stage, or stock sitting
// in the warehouse not yet closed out. Forwarded means the lot fully moved on,
// Closed means someone confirmed it is done with, and Sold means it is not ours
// any more -- none of the three needs attention.
const OPEN_STATUSES = [STATUS.PENDING, STATUS.PARTIAL, STATUS.IN_STOCK];

// The stages a party may be tagged as working at, and the twin of the CHECK on
// stitching_party_uses (079, rebuilt by 087, 088 and 090).
//
// EVERY stage. A tag used to mean "offer me when goods are sent TO this stage",
// which is why it was derived from DESTINATIONS and Processing fell out of it.
// The client has since confirmed that a challan names its SENDER, and every lot
// carries a Stage Party picked from the parties who work at its stage -- so a
// processing house is tagged Processing again, and a buyer Third Party.
const PARTY_USE_STAGES = [...STAGES];

const isValidPartyUse = (s) => PARTY_USE_STAGES.includes(s);

// The kinds of goods a challan may carry. A quality grade chosen per dispatch,
// not per lot: one lot can go out Fresh to one party and Second to another.
const CHALLAN_TYPES = ['Fresh', 'Second', 'Third'];

const isValidChallanType = (s) => CHALLAN_TYPES.includes(s);

// The stages goods arrive at GRADED: one lot per challan, its dozens split into
// Fresh, Second and Third side by side, rather than one lot per grade line. A
// challan into Stitching still makes one lot per line -- the client asked for
// the split from Packing on. A PO receipt booked straight into one of these
// (Packing, a Warehouse, or since 091 Third Party) records the same three.
//
// The split is what ARRIVED. Balance, status and every send limit still run on
// the total dozens, so a lot's grades are never a second balance to keep.
const GRADED_STAGES = ['Packing', 'Warehouse', 'Third Party'];

const isGradedStage = (stage) => GRADED_STAGES.includes(stage);

// The three grade columns, in CHALLAN_TYPES order, keyed by the type they hold.
const GRADE_COLUMNS = { Fresh: 'fresh_dozens', Second: 'second_dozens', Third: 'third_dozens' };

// The stages a lot's own Rate is kept at: those that SEND, because a lot's rate
// is the "<stage> rate" on every challan out of it (one value -- see
// planStageSync in the controller). Warehouse and Third Party send nothing, and
// their Rate column is still the calculated total until the client settles a
// formula for it.
const RATE_STAGES = STAGES.filter(s => (DESTINATIONS[s] || []).length > 0);

const isRateStage = (stage) => RATE_STAGES.includes(stage);

// The stages goods arriving at are CHECKED OVER by a Warehouse POC: our own
// warehouse, and the exit. The two hand-overs that are a genuine second pair of
// eyes -- goods coming into our stock, and goods leaving the business -- rather
// than one job worker passing to the next. A challan into either, and a PO
// receipt on a stitching line booked straight into either, asks for Checked By
// there and nowhere else on the chain. (A receipt for goods that never reach
// the Stitching page always asks -- see receiptTakesChecker.)
const CHECKER_STAGES = [STOCK_STAGE, EXIT_STAGE];

const isCheckerStage = (stage) => CHECKER_STAGES.includes(stage);

// The stages that count DOZENS, and count nothing else. Processing is the last
// stage that deals in metres. A challan leaving it records the metres sent and
// the dozens that came back -- that is where fabric becomes pieces -- and from
// Stitching on, a lot's quantity, its balance and every challan out of it are
// dozens. A lot does not go back to being metres because it moved.
//
// Metres are not forgotten: every dozen lot carries the metres-per-dozen yield
// of the challan (or receipt) where it was converted, because the per-dozen rate
// total needs it to price the per-metre PO rate.
const DOZEN_STAGES = ['Stitching', 'Packing', 'Warehouse', 'Third Party'];

const countsDozens = (stage) => DOZEN_STAGES.includes(stage);

// The unit a lot at this stage is counted in, and its balance kept in.
const balanceUnitFor = (stage) => (countsDozens(stage) ? 'dz' : 'm');

// The unit a stage's OWN rate is quoted in -- and so the unit of the rate on
// any challan LEAVING that stage, since a challan's rate is the rate of the
// stage the goods leave ("Processing rate" on a challan out of Processing).
//
// It follows what the stage counts in: the Processing rate is PER METRE, and
// from Stitching on every rate is PER DOZEN. The client settled this after 087
// had made every challan rate per dozen (CHALLAN_RATE_UNIT, now gone).
//
// Rows keep the unit they were written in (rate_unit), and rateTotal converts
// a per-metre rung at the lot's metres-per-dozen, so older per-dozen Processing
// rates still add up correctly rather than being reread.
const stageRateUnit = (stage) => (countsDozens(stage) ? 'dozen' : 'metre');

// Yield: how many metres it took to make a dozen. NOT STORED -- derived here and
// on the client from the two numbers that are, to two places.
//
// Null rather than 0 or Infinity when either half is missing or the dozens are
// zero, so the UI renders a blank instead of a number that means nothing.
const metresPerDozen = (receivedQty, receivedDozens) => {
  // Checked BEFORE the cast, because Number(null) and Number('') are both 0 --
  // which is finite, and would turn "no quantity recorded" into a yield of 0
  // rather than a blank.
  if (receivedQty == null || receivedQty === '' || receivedDozens == null || receivedDozens === '') {
    return null;
  }
  const qty = Number(receivedQty);
  const dz = Number(receivedDozens);
  if (!Number.isFinite(qty) || !Number.isFinite(dz) || dz <= 0) return null;
  return Math.round((qty / dz) * 100) / 100;
};

const isValidStage = (s) => STAGES.includes(s);

// WHAT A UNIT METRIC MEANS, so a receipt asks only for what it does not already
// know -- and so the UM, not a setting, decides whether goods skip Processing.
// A PO line's UM is a dropdown of what the Outbound Product List publishes, but
// the names on that list are typed by an admin, so the meaning is read off the
// name, case- and space-insensitively, against these fixed lists:
//
//   dozen -- Received Qty IS the dozens.
//   piece -- Received Qty / 12 is the dozens.
//   metre -- Received Qty IS the metres. Qty in metres is filled from it.
//
// Goods bought in dozens or pieces are already made up: they have no metres,
// and they SKIP PROCESSING -- the one stage that works in metres. That replaced
// 091's Fabric / Readymade type, which said the same thing a second time.
// Anything else (taga, kg) means nothing in particular, and the receipt asks for
// the metres and the dozens as it always has. Twin in frontend/src/utils/stitching.js.
const DOZEN_UMS = ['dozen', 'dozens', 'dzn', 'dz', 'doz'];
const METRE_UMS = ['metre', 'metres', 'meter', 'meters', 'mtr', 'mtrs', 'm'];
const PIECE_UMS = ['pcs', 'pc', 'piece', 'pieces'];
const PIECES_PER_DOZEN = 12;

const umKind = (um) => {
  const key = String(um ?? '').toLowerCase().replace(/[\s.]/g, '');
  if (!key) return null;
  if (DOZEN_UMS.includes(key)) return 'dozen';
  if (METRE_UMS.includes(key)) return 'metre';
  if (PIECE_UMS.includes(key)) return 'piece';
  return null;
};

// Bought in dozens or pieces: made-up goods, counted in dozens from the moment
// they are booked in.
const countsInDozens = (kind) => kind === 'dozen' || kind === 'piece';

// The dozens a receipt's UM already settles, or null when they have to be
// counted and typed.
const derivedDozens = (receivedQty, kind) => {
  if (receivedQty == null || receivedQty === '') return null;
  const n = Number(receivedQty);
  if (!Number.isFinite(n)) return null;
  if (kind === 'dozen') return Math.round(n * 100) / 100;
  if (kind === 'piece') return Math.round((n / PIECES_PER_DOZEN) * 100) / 100;
  return null;
};

// A quantity counted in one unit, restated in another -- or null when nothing
// converts the two and the figure has to be counted and typed.
//
// Migration 112: a receipt may be counted in the unit the goods ARRIVE in (Socks
// in pcs against a line ordered in doz, fabric in mtr against one in Taga), and
// the line still counts in its own. Two names for the same unit, or two in the
// same kind (doz and dzn), are the same quantity. Pieces and dozens are twelve
// to the dozen, rounded to 2dp like derivedDozens. Nothing else converts: a
// Taga varies by roll (077), so metres against Taga is typed. Twin in
// frontend/src/utils/stitching.js -- both suites assert the same values.
const umKey = (um) => String(um ?? '').toLowerCase().replace(/[\s.]/g, '');

const convertQty = (qty, fromUm, toUm) => {
  if (qty == null || qty === '') return null;
  const n = Number(qty);
  if (!Number.isFinite(n)) return null;
  const from = umKey(fromUm);
  const to = umKey(toUm);
  if (!from || !to) return null;
  if (from === to) return n;
  const fromKind = umKind(fromUm);
  const toKind = umKind(toUm);
  if (fromKind && fromKind === toKind) return n;
  if (fromKind === 'piece' && toKind === 'dozen') return Math.round((n / PIECES_PER_DOZEN) * 100) / 100;
  if (fromKind === 'dozen' && toKind === 'piece') return Math.round(n * PIECES_PER_DOZEN * 100) / 100;
  return null;
};

// Whether a receipt can carry metres at all: not when bought in dozens or pieces.
const receiptHasMetres = (kind) => !countsInDozens(kind);

// Why a receipt may not land at this stage, or null. Processing counts metres,
// so goods that have none cannot be booked into it. The form shows Processing
// disabled with this as its reason. Twin in frontend/src/utils/stitching.js.
const receiptStageBlockReason = (stage, kind) => {
  if (stage !== 'Processing') return null;
  if (countsInDozens(kind)) return 'Processing counts metres — goods bought in dozens or pieces cannot be received there';
  return null;
};

// Where a lot at this stage may be sent. Empty at the two terminal stages.
const destinationsFor = (stage) => DESTINATIONS[stage] || [];

const canSendTo = (fromStage, toStage) => destinationsFor(fromStage).includes(toStage);

// The FIRST destination, which is the one the chooser pre-selects. It is no
// longer "the next stage" in any binding sense: the user picks, and create()
// validates the pick against destinationsFor(). Kept under the old name because
// the form wants the usual answer selected rather than an empty chooser.
const nextStage = (stage) => destinationsFor(stage)[0] || null;

// There is deliberately no prevStage any more. It described a strictly linear
// chain -- "the stage before this one" -- and the chain branches now, so a lot at
// Packing may have come from Processing or from Stitching and the question has no
// single answer. Every caller that wanted it actually wanted the parent row,
// which the lot already carries as parent_src/parent_id.

const REVERT_REASON_MAX = 300;

const revertReasonError = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return 'A reason is required to withdraw this challan';
  if (text.length > REVERT_REASON_MAX) {
    return `Reason can be at most ${REVERT_REASON_MAX} characters`;
  }
  return null;
};

// How much of a lot has not yet been sent onward, IN THE LOT'S OWN UNIT --
// metres at Processing, dozens from Stitching on (see balanceUnitFor).
// `forwarded` is the sum of live children's sent_qty or sent_dozens to match --
// what LEFT this lot, not what arrived at the next stage, since the shortfall
// between the two is process loss and belongs to the child.
// Never below zero: a challan that ROLLED OVER (migration 113) sent more than
// the lot held, and the lot then has nothing left -- not a negative amount --
// exactly as a PO line's Pending stops at 0. Status is unaffected (anything at
// or below EPSILON is Forwarded). LOT_SELECT clamps the SQL figure the same way.
const balanceOf = (receivedQty, forwarded) => Math.max(0, Number(receivedQty || 0) - Number(forwarded || 0));

// Mirrors computeLineStatus in outboundPOs.controller.js in spirit: a small pure
// function over quantities, never a user-supplied value.
//
// The two terminal stages are special, and only they are. At a warehouse,
// balance is meaningless because nothing forwards out, so a lot reads In Stock
// until someone closes it, which is what records the goods leaving. Third Party
// is the exit and reads Sold flat -- there is no state to track once material
// is not ours.
//
// Packing carried the In Stock rule until Panchal existed, because the chain had
// nowhere else to end. It is an ordinary forwarding stage now and reads
// Pending/Partial/Forwarded like Processing and Stitching do.
//
// receivedQty is the lot's quantity in ITS OWN UNIT -- the caller passes dozens
// for a dozen stage -- so the same comparison works on both sides of the switch.
// There is no In Transit here, and that is a decision rather than an omission.
// Adding a challan IS sending the lot on, so a row never exists in a state where
// the goods have left but not arrived. Shortage is a quantity, not a state: a
// challan sent 40 and back 38 is an ordinary lot holding 38 with 2 short.
const computeStatus = ({ stage, receivedQty, forwarded, closedAt }) => {
  if (stage === EXIT_STAGE) return STATUS.SOLD;
  if (stage === STOCK_STAGE) return closedAt ? STATUS.CLOSED : STATUS.IN_STOCK;
  const balance = balanceOf(receivedQty, forwarded);
  if (balance <= EPSILON) return STATUS.FORWARDED;
  if (Number(forwarded || 0) > EPSILON) return STATUS.PARTIAL;
  return STATUS.PENDING;
};

// The SQL twin of computeStatus, for filtering and sorting a list by status.
// Deliberately duplicated rather than derived in JS after the fact, because
// paging has to happen in the database — filtering afterwards would return short
// pages. A parity test pins the two together, exactly as outboundPOFlags.js
// does for its flag predicates.
const statusSql = (stageCol, qtyCol, forwardedCol, closedAtCol) => `CASE
  WHEN ${stageCol} = '${EXIT_STAGE}' THEN '${STATUS.SOLD}'
  WHEN ${stageCol} = '${STOCK_STAGE}' THEN
    CASE WHEN ${closedAtCol} IS NOT NULL THEN '${STATUS.CLOSED}' ELSE '${STATUS.IN_STOCK}' END
  WHEN ${qtyCol} - ${forwardedCol} <= ${EPSILON} THEN '${STATUS.FORWARDED}'
  WHEN ${forwardedCol} > ${EPSILON} THEN '${STATUS.PARTIAL}'
  ELSE '${STATUS.PENDING}'
END`;

// Money fields accept positive decimals to two places. Zero is allowed and
// meaningful -- a free job genuinely costs 0 rather than nothing being known. Returns an error string, or null when usable.
//
// The 2dp test is a round-trip rather than a regex so it accepts 12, '12.5',
// 12.50 and rejects 12.005 without caring how the number was typed. The 1e-9
// slack absorbs float representation error (0.29 * 100 is 28.999999999999996),
// which a bare !== would reject.
const moneyError = (value, label, { required = false } = {}) => {
  if (value == null || value === '') {
    return required ? `${label} is required` : null;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return `${label} must be a number`;
  if (n < 0) return `${label} must be a number >= 0`;
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-9) {
    return `${label} can have at most 2 decimal places`;
  }
  return null;
};

// The challan a dispatch travels under. It belongs to the DISPATCH -- the row
// created when part of a lot is sent on -- not to the lot it came out of: one
// lot has many challans, and each describes a single hand-over. Migration 073
// makes the number unique within a lot, since two physical challans always have
// two numbers and the number is the only thing telling two dispatches apart.
//
// Free text, deliberately. The user was asked whether "numerical" should mean
// digits-only and chose free text, the same call already made for Incoming No.
// Do not add a digits-only rule without asking again -- challan books that use a
// prefix or a slash would stop being enterable.
//
// Blank is checked at the point of dispatch, which requires one, rather than
// here, so that an edit clearing an unrelated field is not forced to supply it.
const CHALLAN_MAX = 50;

const challanError = (value) => {
  const text = String(value ?? '').trim();
  if (text.length > CHALLAN_MAX) return `Challan No must be ${CHALLAN_MAX} characters or less`;
  return null;
};

// Writing material off destroys a quantity on paper, so the reason is the whole
// record -- "where did 60 go" has to be answerable a year later. Required for the
// same reason a withdrawal's is, and separate from it because the two say
// different things: one is material gone, the other is a row that should never
// have existed.
const WRITE_OFF_REASON_MAX = 300;
const ROLLOVER_REASON_MAX = 300;

const writeOffReasonError = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return 'A reason is required to write material off';
  if (text.length > WRITE_OFF_REASON_MAX) {
    return `Reason can be at most ${WRITE_OFF_REASON_MAX} characters`;
  }
  return null;
};

// WRITE OFF and ROLLOVER on a challan (migration 113, client 2026-12-20) --
// the PO receipt's Qty difference, measured against the lot instead of a PO
// line. The difference is the challan's total sent less what is left on the lot,
// in the lot's unit. Exactly one box is ever offered:
//   write_off  sends LESS: the rest of the lot is never going anywhere, so it is
//              written off in the same save -- the same row the lot's own Write
//              off makes -- and the lot reads Forwarded.
//   rollover   sends MORE: the excess is accepted rather than refused, and the
//              reason is kept on the challan (rollover_reason). Without it, an
//              over-send is refused as it always was.
// Decided once, when the challan is added. Twin in frontend/src/utils/stitching.js, messages verbatim.
const CHALLAN_DIFF_ACTIONS = ['write_off', 'rollover'];

const rolloverReasonError = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return 'A reason is required to roll over the excess';
  if (text.length > ROLLOVER_REASON_MAX) {
    return `Reason can be at most ${ROLLOVER_REASON_MAX} characters`;
  }
  return null;
};

// Which box a difference earns, or null when the challan sends what is left.
const offeredChallanDiff = (diff) => {
  const n = Number(diff);
  if (diff == null || diff === '' || !Number.isFinite(n) || Math.abs(n) <= EPSILON) return null;
  return n < 0 ? 'write_off' : 'rollover';
};

// The ticked box, judged against the difference it claims to explain, then its
// reason. Null when nothing is ticked, or all is well.
const challanDiffError = (action, diff, reason) => {
  if (action == null || action === '') return null;
  if (!CHALLAN_DIFF_ACTIONS.includes(action)) {
    return `Qty difference action must be one of ${CHALLAN_DIFF_ACTIONS.join(', ')}`;
  }
  if (offeredChallanDiff(diff) !== action) {
    return action === 'write_off'
      ? 'Nothing to write off — this challan sends all that is left on the lot'
      : 'Nothing to roll over — this challan does not send more than is left';
  }
  return action === 'write_off' ? writeOffReasonError(reason) : rolloverReasonError(reason);
};

// Quantities use the same 2dp rule but must be strictly positive -- sending or
// receiving zero of something is not a thing that happens. A challan where
// NOTHING came back is not a challan that arrived empty, it is material gone, and
// it is recorded as a write-off against the lot instead.
const qtyError = (value, label) => {
  if (value == null || value === '') return `${label} is required`;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return `${label} must be a number > 0`;
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-9) {
    return `${label} can have at most 2 decimal places`;
  }
  return null;
};

// A party's short form for the "Stitching - SKT" tags: the master's short name
// when an admin set one, otherwise the initials of the name. Initials take the
// first letter of each word, so "Shree Krishna Textiles" reads SKT and a
// one-word name keeps its first three letters rather than a lone letter.
const partyShort = (name, shortName) => {
  const set = String(shortName ?? '').trim();
  if (set) return set;
  const words = String(name ?? '').trim().split(/[\s.&,-]+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.map(w => w[0]).join('').toUpperCase();
};

// THE INCOMING NO A LOT IS KNOWN BY (115, the user 2026-12-23).
//
// Everyone who takes goods in keeps his own book: each job-work party numbers
// what arrives in its own series (MKC-29 at Mahakali creation, SVS-29 at
// Siddhivinayak -- two different lots), and each warehouse in its gate register
// (Panchal's 387). So the number alone is not the lot: the code of the book it
// is in comes with it. Staff type only the digits. The code is read off the
// holder at read time, never stored:
//   - at a warehouse, the warehouse's own prefix (PNL, SKW),
//   - at Processing, Stitching or Packing, the Stage Party's Inc No code --
//     falling back to the stage prefix (STC) while the lot has no party, or a
//     party with no code, so a number never prints bare,
//   - at Third Party, none: nothing arrives there to number.
//
// The number typed on the ORIGIN receipt is the OG. A lot further down the
// chain shows the code of whoever holds it now ahead of that OG -- SVS-26 at
// Siddhivinayak, VM / SVS-26 once Vicky Mhatre packs it, PNL / SVS-26 at
// Panchal -- so Vicky's own 26th lot (VM-26) never reads the same as
// Siddhivinayak's 26th in her hands, and one search for SVS-26 finds the chain.
//
// SQL only, server-side: the page filters and sorts on the label before paging,
// and every screen shows the label the server sends. Arguments are SQL
// expressions.
const INC_CODE_MIN = 2;
const INC_CODE_MAX = 5;
const INC_CODE_RE = /^[A-Za-z]{2,5}$/;
const LABEL_SEPARATOR = ' / ';

// The code of whoever holds a lot at `stage`. Stage names are this module's own
// constants, never user input, so they are inlined.
const holderCodeSql = (stage, prefix, partyCode) => `(CASE
    WHEN ${stage} = '${EXIT_STAGE}' THEN NULL
    WHEN ${stage} = '${STOCK_STAGE}' THEN ${prefix}
    ELSE COALESCE(NULLIF(TRIM(${partyCode}), ''), ${prefix}) END)`;

// "<code>-<number>". A number typed before 2026-12-19 that is not one
// (151 (MKC-12)) prints exactly as typed: it may hold a code already, and adding
// another would only garble it. GLOB '*[^0-9]*' is "holds a non-digit".
const incomingLabelSql = (code, no) => `(CASE
    WHEN ${no} IS NULL OR TRIM(${no}) = '' THEN NULL
    WHEN TRIM(${no}) GLOB '*[^0-9]*' OR ${code} IS NULL OR TRIM(${code}) = '' THEN TRIM(${no})
    ELSE ${code} || '-' || TRIM(${no}) END)`;

// A lot's own label from the three LOTS_CTE carries: an origin lot IS the OG, a
// lot further down shows its holder's code ahead of the OG -- or just the OG
// while the goods are still with the party whose book it is in.
const lotIncomingLabelSql = ({ src, stage, holderCode, originCode, originLabel }) => `(CASE
    WHEN ${src} = 'receipt' THEN ${originLabel}
    WHEN ${stage} = '${EXIT_STAGE}' OR ${originLabel} IS NULL THEN NULL
    WHEN ${holderCode} IS NULL OR ${holderCode} = ${originCode} COLLATE NOCASE THEN ${originLabel}
    ELSE ${holderCode} || '${LABEL_SEPARATOR}' || ${originLabel} END)`;

// A party's Inc No code: optional on the master, 2 to 5 letters, stored in
// capitals. Twin of incCodeError in frontend/src/utils/stitching.js -- keep the
// messages verbatim.
const normIncCode = (value) => {
  const s = String(value ?? '').trim();
  return s ? s.toUpperCase() : null;
};
const incCodeError = (value) => {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!INC_CODE_RE.test(s)) return `Inc No code must be ${INC_CODE_MIN} to ${INC_CODE_MAX} letters (A–Z)`;
  return null;
};

// The receipt's number is the OG, so the party it is booked under must have a
// code to print it with. Twin in frontend/src/utils/stitching.js, verbatim.
const noIncCodeMessage = (name) =>
  `${name} has no Inc No code — set one in Admin → Purchase Config → Stitching Parties`;

// "<Stage> - <party short>" -- how a party picked on a challan is shown under the
// PO party it all started with. The stage is the one the goods LEFT: the party
// on a challan is the one that held them there, which is also the stage the
// challan's rate is named for ("Stitching - MC" beside a Stitching rate).
const partyTag = (stage, name, shortName) => `${stage} - ${partyShort(name, shortName)}`;

// THE PER-DOZEN RATE TOTAL. components are the lot's rates as they were
// entered, each with its unit: [{ label, rate, unit: 'metre'|'dozen'|'piece' }].
// A per-metre rate costs (rate x metres-per-dozen) per dozen. A per-dozen rate
// is already there. A per-piece rate -- goods bought by the piece -- costs
// twelve times itself per dozen, no yield needed.
//
// The total is per dozen once the lot has a yield, or once it counts dozens
// with no metres anywhere in its chain (`dozenLot` -- goods bought in dozens
// or pieces), where a per-metre rung simply cannot be priced. A lot
// still at Processing has neither, so every component is per metre and the
// total is returned per metre instead, and says so in `unit`.
//
// Returns { total, unit, lines }. Each line keeps the original rate and unit
// next to what it contributed, which is exactly what the tooltip spells out.
const round2 = (n) => Math.round(n * 100) / 100;

const rateTotal = (components, mPerDozen, { dozenLot = false } = {}) => {
  const present = (components || []).filter(c => c.rate != null && c.rate !== '');
  const mpd = mPerDozen == null ? null : Number(mPerDozen);
  const hasYield = mpd != null && Number.isFinite(mpd) && mpd > 0;
  const perDozen = hasYield || dozenLot;
  const lines = present.map(c => {
    const rate = Number(c.rate);
    let value;
    if (c.unit === 'piece') value = perDozen ? rate * PIECES_PER_DOZEN : null;
    else if (c.unit === 'dozen') value = perDozen ? rate : null;
    // A per-metre rung prices through the yield. With none -- a lot still at
    // Processing -- the total is per metre and the rung counts as it is. A
    // dozen lot with no metres anywhere cannot price it at all.
    else if (hasYield) value = rate * mpd;
    else value = perDozen ? null : rate;
    return { label: c.label, rate, unit: c.unit, contributes: value == null ? null : round2(value) };
  });
  const total = round2(lines.reduce((sum, l) => sum + (l.contributes || 0), 0));
  return { total: lines.length ? total : null, unit: perDozen ? 'dozen' : 'metre', m_per_dozen: hasYield ? mpd : null, lines };
};

module.exports = {
  STAGES, STATUS, OPEN_STATUSES, EPSILON,
  DESTINATIONS, EXIT_STAGE, STOCK_STAGE, stageLabel, DOZEN_STAGES, stageRateUnit,
  PARTY_USE_STAGES, CHALLAN_TYPES, GRADED_STAGES, GRADE_COLUMNS, RATE_STAGES, CHECKER_STAGES,
  REVERT_REASON_MAX, WRITE_OFF_REASON_MAX, CHALLAN_MAX,
  CHALLAN_DIFF_ACTIONS, ROLLOVER_REASON_MAX, rolloverReasonError, offeredChallanDiff, challanDiffError,
  DOZEN_UMS, METRE_UMS, PIECE_UMS, PIECES_PER_DOZEN, umKind, countsInDozens, derivedDozens,
  convertQty, receiptHasMetres, receiptStageBlockReason,
  isValidStage, isValidPartyUse, isValidChallanType, isGradedStage, isRateStage, isCheckerStage,
  countsDozens, balanceUnitFor, metresPerDozen,
  partyShort, partyTag, rateTotal,
  INC_CODE_MIN, INC_CODE_MAX, INC_CODE_RE, LABEL_SEPARATOR,
  holderCodeSql, incomingLabelSql, lotIncomingLabelSql, normIncCode, incCodeError, noIncCodeMessage,
  nextStage, destinationsFor, canSendTo,
  balanceOf, computeStatus, statusSql,
  moneyError, qtyError, revertReasonError, writeOffReasonError, challanError,
};
