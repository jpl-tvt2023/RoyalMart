import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import Modal from '../../components/ui/Modal';
import Button from '../../components/ui/Button';
import {
  listStitchingPartyNames, addStitchingChallan, updateStitchingLot,
} from '../../api/stitching.api';
import { listUsersLite } from '../../api/users.api';
import { listWarehouses } from '../../api/warehouses.api';
import { ROLES } from '../../utils/roles';
import { checkerOptionsFor } from '../../utils/checkers';
import {
  CHALLAN_MAX, CHALLAN_TYPES, challanError, qtyError, moneyError, fmtNum, EPSILON,
  destinationsFor, nextStage, EXIT_STAGE, STOCK_STAGE, DESTINATION_HINTS,
  countsDozens, metresPerDozen, stageRateLabel, isGradedStage, GRADE_COLUMNS, stageRateUnit,
  destinationOptions, warehouseTabKey, warehouseIncLabel, isCheckerStage,
  offeredChallanDiff, challanDiffError, WRITE_OFF_REASON_MAX,
} from '../../utils/stitching';
import { sortByText } from '../../utils/sort';

const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
const cellInputCls = 'w-full px-2 py-1.5 border border-gray-200 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-[#c1121f]/30 focus:border-[#c1121f]';
const labelCls = 'block text-xs font-medium text-gray-600 mb-1';

const EMPTY_HEADER = {
  challan_no: '', party_name: '',
  process_rate: '', outbound_bill_no: '',
  checked_by: '', warehouse_incoming_no: '',
};

// One line of the challan, for one grade.
const newLine = (challanType = '') => ({
  key: Math.random().toString(36).slice(2),
  challan_type: challanType, sent_qty: '', received_dozens: '', sent_dozens: '',
});

// A new challan into Stitching lists every grade, Fresh, Second and Third, the
// way the graded grid does -- the user fills in the ones that were sent.
const gradeLines = () => CHALLAN_TYPES.map(t => newLine(t));

// A grade row the user left empty (blank or 0 everywhere) was not sent, so it
// is skipped rather than refused.
const lineFilled = (l) => [l.sent_qty, l.received_dozens, l.sent_dozens].some(v => Number(v) > 0);

// The three boxes a graded destination takes, 0 until filled in.
const EMPTY_GRADES = { Fresh: '0', Second: '0', Third: '0' };

const unitText = (dozen) => (dozen ? ' dozen' : 'm');
const sum = (xs) => Math.round(xs.reduce((s, x) => s + (Number(x) || 0), 0) * 100) / 100;

/**
 * What this challan sends against what is left on the lot, and what is being
 * done about the difference (migration 113) -- the PO receipt's Qty difference,
 * measured against the lot. Exactly one box is ever offered: Write off when
 * the challan leaves some behind that is never going anywhere, Rollover when it
 * sends more than the lot held. Ticking one asks why. New challans only -- it is
 * decided once, as on a receipt.
 */
function ChallanDifference({ diff, available, unit, action, setAction, reason, setReason }) {
  const offered = offeredChallanDiff(diff);
  return (
    <div className="rounded-lg border border-gray-200 px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <span className={labelCls}>Qty difference</span>
        <span className={`text-sm font-semibold ${
          diff == null || Math.abs(diff) <= EPSILON ? 'text-gray-400'
            : diff < 0 ? 'text-amber-700' : 'text-[#003049]'
        }`}
        >
          {diff == null ? '—' : `${diff > 0 ? '+' : ''}${fmtNum(diff)}${unit}`}
        </span>
      </div>
      <p className="mt-0.5 text-[11px] text-gray-400">
        Against {fmtNum(available)}{unit} left on this lot. Sending less leaves the rest on it, unless it is written off.
      </p>

      <div className="mt-3 flex flex-wrap gap-4">
        {[
          ['write_off', 'Write off', 'The rest is never going anywhere — writes it off this lot'],
          ['rollover', 'Rollover', 'Accept the excess — more than the lot held'],
        ].map(([key, label, hint]) => (
          <label
            key={key}
            className={`flex items-start gap-2 text-sm ${
              offered === key ? 'text-[#003049]' : 'text-gray-300 cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              disabled={offered !== key}
              checked={action === key}
              onChange={() => setAction(action === key ? '' : key)}
              className="mt-0.5 accent-[#c1121f]"
            />
            <span>
              {label}
              {offered === key && <span className="block text-[11px] text-gray-400">{hint}</span>}
            </span>
          </label>
        ))}
      </div>

      {action && (
        <div className="mt-3">
          <label className={labelCls}>
            Reason<span className="text-red-500"> *</span>
          </label>
          <textarea
            rows={2}
            value={reason}
            onChange={e => setReason(e.target.value)}
            className={inputCls}
            maxLength={WRITE_OFF_REASON_MAX}
            placeholder={action === 'write_off' ? 'e.g. shortage after packing' : 'e.g. stitcher made extra pieces from offcuts'}
          />
        </div>
      )}
    </div>
  );
}

function Field({ label, required, children, hint }) {
  return (
    <div>
      <label className={labelCls}>
        {label}{required && <span className="text-red-500"> *</span>}
      </label>
      {children}
      {hint && <p className="mt-1 text-[11px] text-gray-400">{hint}</p>}
    </div>
  );
}

/**
 * Send part of a lot somewhere: a later stage, the warehouse, or out of the
 * business to a buyer.
 *
 * ONE ACT, not two. Adding a challan is sending the lot on, so this records the
 * whole hand-over — what left, what came back and what the stage cost. There is
 * no in-transit state to fill in later.
 *
 * ONE CHALLAN, ONE ROW PER GRADE. The header — destination, challan no, party,
 * rate and the hand-over fields — is said once. Below it the three grades are
 * always listed, Fresh, Second and Third, as on the graded grid; the user fills
 * in the ones that were sent and leaves the rest empty. Into Stitching each
 * filled grade becomes its own lot, because the grades travel separately from
 * there. A total row sits above the rows so the challan's whole is visible
 * while it is typed.
 *
 * WHAT A ROW HOLDS depends on the lot it leaves:
 * - Out of PROCESSING, the last stage in metres, a row is Grade · Sent Qty (m)
 *   · Dozens Received · Metre per Dozen. This is where fabric becomes pieces.
 * - Out of any stage that already counts dozens, a row is Grade · Dozens
 *   Sent. What was sent IS what arrives — the dozens sent become the next lot's
 *   dozens received.
 *
 * THE RATE belongs to the stage the goods are LEAVING, in that stage's unit:
 * raised from the Processing tab it is the Processing rate, PER METRE; from
 * Stitching or Packing it is per dozen. One rate per challan, shared by its
 * lines.
 *
 * EDIT MODE. Pass `challan` and this corrects one existing line. The header is
 * shared, so a header change is applied by the server to every line of the
 * challan; the line's own fields change on this line only. The destination is
 * not offered — moving a challan would relocate a live lot and everything
 * hanging off it. Withdraw and re-raise for that.
 *
 * CHECKED BY is asked at two destinations and nowhere else: arriving in one of
 * OUR warehouses, and leaving the business. Everywhere else the server stamps
 * whoever entered the row. A warehouse also gets its own incoming number — the
 * carried-down one tracks the material, "<code> Inc No" (PCL Inc No at Panchal)
 * is what the warehouse files it under.
 *
 * EACH WAREHOUSE IS ITS OWN TILE (migration 096). The Warehouse stage alone does
 * not say where the stock will sit, so the chooser offers every active
 * warehouse by name, and picking one sends its id with the stage. When the
 * usual first destination is a warehouse and there are several, none is
 * pre-selected: guessing between two warehouses is worse than asking.
 *
 * THE PARTY IS THE SENDER — whoever holds the goods at the stage they leave —
 * so it is offered from the parties tagged for the SOURCE stage, and it is the
 * lot's own Stage Party, as the rate is the lot's own Rate. Both are pre-filled
 * from the lot, and whatever is saved here becomes the lot's and every earlier
 * challan's out of it: the server keeps them one value.
 *
 * GRADED DESTINATIONS (Packing, a warehouse, Third Party) take the challan as ONE
 * lot, so the line items become three fixed boxes — Fresh, Second, Third, 0
 * by default — and, out of Processing, one Sent Qty (m) for the whole challan.
 */
export default function ChallanModal({ lot, challan = null, onClose, onSaved }) {
  const isEdit = !!challan;
  // A new challan starts from the lot's own Stage Party and Rate -- they are one
  // value with every challan out of it. The modal mounts fresh for each open,
  // so the lot is fixed for its life; an edit overwrites these below.
  const [form, setForm] = useState(() => ({
    ...EMPTY_HEADER,
    party_name: lot?.stage_party_name || '',
    process_rate: lot?.stage_rate ?? '',
  }));
  // Every grade on a new challan. An edit corrects one existing line, and the
  // prefill below replaces this with that one line.
  const [lines, setLines] = useState(() => (challan ? [newLine()] : gradeLines()));
  // A graded destination's grid, and the metres for the whole challan when it
  // leaves Processing. Held apart from `lines`: a Processing lot can switch
  // between a Stitching challan (lines) and a graded one (the grid).
  const [grades, setGrades] = useState(EMPTY_GRADES);
  const [gradedSentQty, setGradedSentQty] = useState('');
  // Write off / Rollover on a new challan (113), and why.
  const [diffTick, setDiffTick] = useState('');
  const [diffReason, setDiffReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [parties, setParties] = useState([]);
  const [partiesLoaded, setPartiesLoaded] = useState(false);
  const [checkers, setCheckers] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  // The picked destination TILE: a stage, or "Warehouse:<id>" for one warehouse.
  // On an edit it is fixed — it is where the row already sits. A new challan
  // starts on the usual first destination, unless that is a warehouse, which
  // waits for the list (and for the user, when there are several).
  const [choiceKey, setChoiceKey] = useState(() => {
    if (challan) return challan.stage === STOCK_STAGE ? warehouseTabKey(challan.warehouse_id) : challan.stage;
    const first = nextStage(lot?.stage);
    return first && first !== STOCK_STAGE ? first : null;
  });

  // An edit keeps showing the warehouse the challan went to, even one retired
  // since -- the tile it sits on must not vanish from under it.
  const keepsOwn = challan?.stage === STOCK_STAGE && challan?.warehouse_id != null
    && !warehouses.some(w => w.id === challan.warehouse_id && w.is_active);
  const chooserWarehouses = keepsOwn
    ? [...warehouses, { id: challan.warehouse_id, name: challan.warehouse_name, code: challan.warehouse_code, is_active: 1 }]
    : warehouses;
  const options = destinationOptions(destinationsFor(lot?.stage), chooserWarehouses);
  const choice = options.find(o => o.key === choiceKey) || null;
  const target = choice?.stage ?? null;
  const targetWarehouse = choice?.warehouse ?? null;
  const sourceStage = lot?.stage;
  // Out of a lot that already counts dozens, lines are dozens only.
  const parentDozen = countsDozens(sourceStage);
  const unit = unitText(parentDozen);
  const isExit = target === EXIT_STAGE;
  const isStock = target === STOCK_STAGE;
  const needsChecker = isCheckerStage(target);
  const graded = isGradedStage(target);
  const rateUnit = stageRateUnit(sourceStage);
  const rateLabel = `${stageRateLabel(sourceStage)} (per ${rateUnit})`;

  // What this challan may draw on, in the parent's unit. On an edit the line's
  // own quantity is already counted in the parent's forwarded total, so add it
  // back — the same arithmetic the server's update() does.
  const ownSent = isEdit ? Number(parentDozen ? challan?.sent_dozens : challan?.sent_qty) || 0 : 0;
  const available = Math.round((Number(lot?.balance || 0) + ownSent) * 100) / 100;

  const sentOf = (l) => (parentDozen ? l.sent_dozens : l.sent_qty);
  const dozensOf = (l) => (parentDozen ? l.sent_dozens : l.received_dozens);
  const gradeTotal = sum(CHALLAN_TYPES.map(t => grades[t]));
  const totalSent = graded
    ? (parentDozen ? gradeTotal : sum([gradedSentQty]))
    : sum(lines.map(sentOf));
  const totalDozens = graded ? gradeTotal : sum(lines.map(dozensOf));
  // What this challan sends against what is left (113): negative leaves some
  // behind, positive is more than the lot held. Nothing typed yet, nothing to
  // say. A tick that no longer fits the figure is dropped, not sent.
  const diff = !isEdit && totalSent > EPSILON ? Math.round((totalSent - available) * 100) / 100 : null;
  const diffAction = diffTick && offeredChallanDiff(diff) === diffTick ? diffTick : '';
  const totalPerDozen = parentDozen ? null : metresPerDozen(totalSent || '', totalDozens || '');

  // The sender is whoever holds the goods at the stage they LEAVE, so the list
  // is the parties tagged for the source stage -- the same list the lot's Stage
  // Party is picked from. Fetched when the modal opens: the master can change
  // under a tab that has been sitting open.
  useEffect(() => {
    let cancelled = false;
    setPartiesLoaded(false);
    (async () => {
      try {
        const names = await listStitchingPartyNames(sourceStage);
        if (cancelled) return;
        setParties(sortByText(names || []));
        setPartiesLoaded(true);
      } catch {
        if (!cancelled) toast.error('Could not load the party list');
      }
    })();
    return () => { cancelled = true; };
  }, [lot?.lot_key, sourceStage]);


  // The party picked before, kept selectable even when it is no longer tagged
  // for this stage -- an existing lot must not show a blank it does not have.
  const partyOptions = form.party_name && !parties.includes(form.party_name)
    ? [...parties, form.party_name] : parties;

  // The other challans already out of this lot, which a change to the party or
  // rate here will change too. Counted by challan, not by line.
  const otherChallans = new Set((lot?.outgoing || [])
    .filter(c => !c.is_write_off
      && !(challan && c.challan_no === challan.challan_no && c.party_name === challan.party_name))
    .map(c => `${c.challan_no}|${c.party_name}`)).size;
  const stageFieldsChanged = String(form.party_name || '') !== String(lot?.stage_party_name || '')
    || String(form.process_rate ?? '') !== String(lot?.stage_rate ?? '');

  // Fetched when the modal opens rather than once per page: the roster can
  // change under a tab that has been sitting open.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const users = await listUsersLite({ role: ROLES.WAREHOUSE_POC });
        if (!cancelled) setCheckers(users || []);
      } catch {
        if (!cancelled) toast.error('Could not load the Warehouse POC list');
      }
    })();
    return () => { cancelled = true; };
  }, [challan?.id]);

  // The warehouses, fetched on open for the same reason: one added in Purchase
  // Config a minute ago must be a tile here without a reload. Once they are in,
  // a new challan whose usual first destination is a warehouse pre-selects it
  // -- but only when there is exactly one to pick.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = (await listWarehouses()) || [];
        if (cancelled) return;
        setWarehouses(rows);
        if (!challan) {
          const opts = destinationOptions(destinationsFor(lot?.stage), rows);
          const first = opts[0];
          const ambiguous = first?.stage === STOCK_STAGE && opts.filter(o => o.stage === STOCK_STAGE).length > 1;
          setChoiceKey(k => k ?? (first && !ambiguous ? first.key : null));
        }
      } catch {
        if (!cancelled) toast.error('Could not load the warehouse list');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lot?.lot_key, challan?.id]);

  // Prefill once per challan line being edited.
  useEffect(() => {
    if (!challan) return;
    setForm({
      challan_no: challan.challan_no ?? '',
      party_name: challan.party_name ?? '',
      process_rate: challan.process_rate ?? '',
      outbound_bill_no: challan.outbound_bill_no ?? '',
      checked_by: challan.checked_by ?? '',
      warehouse_incoming_no: challan.warehouse_incoming_no ?? '',
    });
    setLines([{
      ...newLine(),
      challan_type: challan.challan_type ?? '',
      sent_qty: challan.sent_qty ?? '',
      received_dozens: challan.received_dozens ?? '',
      sent_dozens: challan.sent_dozens ?? '',
    }]);
    // A graded lot is edited as the grid it was raised with.
    setGrades(Object.fromEntries(CHALLAN_TYPES.map(t => [t, String(challan[GRADE_COLUMNS[t]] ?? 0)])));
    setGradedSentQty(challan.sent_qty ?? '');
    setChoiceKey(challan.stage === STOCK_STAGE ? warehouseTabKey(challan.warehouse_id) : challan.stage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challan?.id]);

  const setField = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const setGrade = (t, v) => setGrades(g => ({ ...g, [t]: v }));
  const setLine = (key, patch) => setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l)));

  // What goes to the server: on a new challan the grades that were filled in,
  // on an edit the one line being corrected.
  const sendLines = isEdit ? lines : lines.filter(lineFilled);

  // Twin of lineFieldsError on the server, message for message and in the same
  // order: type, then quantity.
  const lineError = (l, prefix) => {
    if (!l.challan_type) return `${prefix}Challan Type is required`;
    if (parentDozen) {
      const err = qtyError(l.sent_dozens, 'Dozens Sent');
      return err ? `${prefix}${err}` : null;
    }
    const sentErr = qtyError(l.sent_qty, 'Sent Qty');
    if (sentErr) return `${prefix}${sentErr}`;
    const dzErr = qtyError(l.received_dozens, 'Dozens Received');
    return dzErr ? `${prefix}${dzErr}` : null;
  };

  // Mirrors the server's rules AND their order, which is the form's order:
  // where to, then party and challan no, then each line, then the rest of the
  // header, then the balance -- so the message shown here is the one the server
  // would return.
  const fieldError = () => {
    // Client-only: the server falls back to the first destination when none is
    // named, but a tile left unpicked here is an unanswered question -- in
    // practice, which of several warehouses.
    if (!choice) return 'Choose where to send this lot';
    if (!String(form.party_name || '').trim()) return 'Party Name is required';
    if (!String(form.challan_no || '').trim()) return 'Challan No is required';
    const challanErr = challanError(form.challan_no);
    if (challanErr) return challanErr;
    if (graded) {
      // Twin of gradesFieldsError on the server: the metres above the grid
      // first, then each grade, then that they come to something.
      if (!parentDozen) {
        const sentErr = qtyError(gradedSentQty, 'Sent Qty');
        if (sentErr) return sentErr;
      }
      for (const t of CHALLAN_TYPES) {
        const err = moneyError(grades[t], `${t} dozens`);
        if (err) return err;
      }
      if (gradeTotal <= EPSILON) return 'Enter the dozens for at least one grade';
    } else {
      // Rows are named by their grade here rather than by the server's "Line
      // N:", which would count only the rows sent and so name the wrong one.
      if (!sendLines.length) return 'Enter the dozens for at least one grade';
      for (const l of sendLines) {
        const err = lineError(l, isEdit ? '' : `${l.challan_type}: `);
        if (err) return err;
      }
    }
    const rateErr = moneyError(form.process_rate, stageRateLabel(sourceStage));
    if (rateErr) return rateErr;
    if (needsChecker && !form.checked_by) return 'Checked By is required';
    if (isExit && !String(form.outbound_bill_no || '').trim()) {
      return 'Outbound Bill No is required when sending to a third party';
    }
    // Twin of the warehouse number check in validateEntryFields on the server,
    // named for the warehouse's code: "PCL Inc No is required when sending to Panchal".
    if (isStock && !String(form.warehouse_incoming_no || '').trim()) {
      return `${warehouseIncLabel(targetWarehouse)} is required when sending to ${targetWarehouse?.name || 'a warehouse'}`;
    }
    // More than the lot holds is refused unless the excess is rolled over --
    // then the box and its reason are judged, as the server does (113).
    if (totalSent - available > EPSILON && diffAction !== 'rollover') {
      return `Cannot send ${totalSent}${unit} — only ${available}${unit} is left on this lot`;
    }
    if (!isEdit) {
      const diffErr = challanDiffError(diffAction || null, diff, diffReason);
      if (diffErr) return diffErr;
    }
    return null;
  };

  const linePayload = (l) => (parentDozen
    ? { challan_type: l.challan_type, sent_dozens: Number(l.sent_dozens) }
    // received_qty is deliberately NOT sent. The server defaults it to
    // sent_qty, and letting it do so keeps one rule rather than two.
    : { challan_type: l.challan_type, sent_qty: Number(l.sent_qty), received_dozens: Number(l.received_dozens) });

  // The graded shape: the three grades, and the metres when leaving Processing.
  const gradePayload = () => ({
    grades: Object.fromEntries(CHALLAN_TYPES.map(t => [t, Number(grades[t]) || 0])),
    ...(parentDozen ? {} : { sent_qty: Number(gradedSentQty) }),
  });

  const submit = async (e) => {
    e.preventDefault();
    const err = fieldError();
    if (err) { toast.error(err); return; }
    setSaving(true);
    const header = {
      challan_no: form.challan_no.trim(),
      party_name: form.party_name.trim(),
      process_rate: form.process_rate === '' ? null : Number(form.process_rate),
      outbound_bill_no: isExit ? form.outbound_bill_no.trim() : null,
      warehouse_incoming_no: isStock ? form.warehouse_incoming_no.trim() : null,
      // Omitted, not nulled, everywhere else: an absent key is what tells the
      // server to stamp the session user.
      ...(needsChecker ? { checked_by: Number(form.checked_by) } : {}),
    };
    try {
      if (isEdit) {
        // One row, flat: no parent and no target stage — an edit corrects this
        // row where it stands. Header fields reach its sibling lines server-side,
        // and the party and rate reach the lot and every challan out of it.
        await updateStitchingLot(challan.id, {
          ...header, ...(graded ? gradePayload() : linePayload(lines[0])),
        });
        toast.success(`Challan ${header.challan_no} updated`);
      } else {
        await addStitchingChallan({
          parent_src: lot.src, parent_id: lot.id, target_stage: target,
          // Into the Warehouse stage, which warehouse.
          ...(isStock ? { warehouse_id: targetWarehouse.id } : {}),
          ...header, ...(graded ? gradePayload() : { lines: sendLines.map(linePayload) }),
          ...(diffAction ? { qty_diff_action: diffAction, qty_diff_reason: diffReason.trim() } : {}),
        });
        const what = `${totalSent}${unit}${!graded && sendLines.length > 1 ? ` in ${sendLines.length} grades` : ''}`;
        const writtenOff = diffAction === 'write_off' ? ` — ${fmtNum(-diff)}${unit} written off` : '';
        // The party is the sender now, so a sale does not name the buyer here --
        // that is the Third Party lot's own Stage Party, set on its tab.
        toast.success((isExit ? `Sold ${what}` : `Sent ${what} to ${targetWarehouse?.name || target}`) + writtenOff);
      }
      onSaved();
    } catch (err2) {
      toast.error(err2.response?.data?.message
        || (isEdit ? 'Could not update the challan' : 'Could not add the challan'));
    } finally {
      setSaving(false);
    }
  };

  if (!lot) return null;

  return (
    <Modal isOpen onClose={onClose} title={isEdit ? 'Edit Challan Line' : 'Add Challan'} size="xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-4 py-3 text-sm">
          <div className="font-medium text-[#003049]">
            {lot.item_name}{lot.variant ? ` — ${lot.variant}` : ''}
          </div>
          <div className="text-gray-500 text-xs mt-0.5">
            {lot.stage_label || lot.stage} · {lot.vendor_name || lot.party_name} · PO {lot.po_order_no}
            {lot.incoming_prefix || lot.incoming_no
              ? ` · ${lot.incoming_prefix || ''}${lot.incoming_no || ''}` : ''}
          </div>
          <div className="text-gray-600 text-xs mt-1">
            Available <span className="font-semibold text-[#003049]">{fmtNum(available)}{unit}</span>
            {' · PO Qty '}{fmtNum(lot.po_qty_metres)}m
            {lot.metres_per_dozen != null && ` · ${fmtNum(lot.metres_per_dozen)} m/dozen`}
          </div>
        </div>

        {/* ONE decision, made first, with the real destinations named. */}
        <div>
          <label className={labelCls}>
            Send this lot to <span className="text-red-500">*</span>
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {/* One tile per place: each stage, and each active warehouse by name. */}
            {options.map(opt => {
              const selected = opt.key === choiceKey;
              return (
                <button
                  type="button"
                  key={opt.key}
                  onClick={() => !isEdit && setChoiceKey(opt.key)}
                  disabled={isEdit && !selected}
                  aria-pressed={selected}
                  className={`rounded-lg border px-3 py-2 text-left transition ${
                    selected
                      ? 'border-[#c1121f] bg-[#c1121f]/5 ring-2 ring-[#c1121f]/20'
                      : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  } ${isEdit && !selected ? 'opacity-40 cursor-not-allowed' : ''}`}
                >
                  <div className={`text-sm font-medium ${selected ? 'text-[#c1121f]' : 'text-[#003049]'}`}>
                    {opt.warehouse ? opt.warehouse.name : opt.stage}
                  </div>
                  <div className="text-[11px] text-gray-400 leading-tight">
                    {DESTINATION_HINTS[opt.stage]}
                  </div>
                </button>
              );
            })}
          </div>
          {isEdit && (
            <p className="mt-1 text-[11px] text-gray-400">
              An edit corrects this challan where it is. To send it somewhere else, withdraw it and raise a new one.
              Challan No, Party, rate and the hand-over fields apply to every line of the challan.
              Party and rate are also this lot&apos;s Stage Party and Rate, so they change on every challan sent out of it.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Challan No" required>
            <input
              autoFocus
              value={form.challan_no}
              onChange={e => setField('challan_no', e.target.value)}
              className={inputCls}
              maxLength={CHALLAN_MAX}
              placeholder="e.g. 12345"
            />
          </Field>

          {/* The SENDER: a dropdown of the parties tagged for the stage the
              goods are leaving, pre-filled with this lot's Stage Party. */}
          <Field
            label="Party Name"
            required
            hint={partiesLoaded && !parties.length
              ? `No party is tagged for ${sourceStage} — add one in Admin → Purchase Config`
              : `Who is sending the goods — the party at ${sourceStage}`}
          >
            <select
              value={form.party_name}
              onChange={e => setField('party_name', e.target.value)}
              className={inputCls}
            >
              <option value="">Select...</option>
              {partyOptions.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>

        </div>

        {graded ? (
          // THE GRADE GRID — one lot at the destination, its dozens by grade.
          // Out of Processing the metres are said once, for the whole challan.
          <div className="space-y-3">
            {!parentDozen && (
              <Field label="Sent Qty (m)" required hint="The metres on this challan, all grades together">
                <input
                  type="number" min={0.01} step="0.01"
                  value={gradedSentQty}
                  onChange={e => setGradedSentQty(e.target.value)}
                  className={inputCls}
                />
              </Field>
            )}
            <div>
              <label className={labelCls}>
                {parentDozen ? 'Dozens Sent' : 'Dozens Received'}, by grade <span className="text-red-500">*</span>
              </label>
              <div className="overflow-x-auto border border-gray-200 rounded-lg">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-xs text-gray-500">
                    <tr>
                      <th className="px-2 py-2 text-left font-medium">Grade</th>
                      <th className="px-2 py-2 text-left font-medium">{parentDozen ? 'Dozens Sent' : 'Dozens Received'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    <tr className="bg-[#fdf0d5]/40 text-xs font-semibold text-[#003049]">
                      <td className="px-2 py-2">Total</td>
                      <td className="px-2 py-2">
                        {parentDozen
                          ? `${fmtNum(totalDozens)} dozen of ${fmtNum(available)}`
                          : `${fmtNum(totalSent)}m of ${fmtNum(available)}m → ${fmtNum(totalDozens)} dozen`
                            + (totalPerDozen == null ? '' : ` · ${fmtNum(totalPerDozen)} m/dz`)}
                      </td>
                    </tr>
                    {CHALLAN_TYPES.map(t => (
                      <tr key={t}>
                        <td className="px-2 py-1.5 text-gray-700">{t}</td>
                        <td className="px-2 py-1.5">
                          <input
                            type="number" min={0} step="0.01"
                            value={grades[t]}
                            onChange={e => setGrade(t, e.target.value)}
                            className={cellInputCls}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-[11px] text-gray-400">
                Arrives as one lot, with Fresh, Second and Third counted separately. Leave a grade at 0 if none was sent.
              </p>
            </div>
          </div>
        ) : (
        /* ONE ROW PER GRADE — Fresh, Second and Third always listed, like the
            graded grid. The total sits on top, so the challan's whole is read
            before its parts. */
        <div>
          <label className={labelCls}>
            {parentDozen ? 'Dozens Sent' : 'Sent and received'}, by grade <span className="text-red-500">*</span>
          </label>
          <div className="overflow-x-auto border border-gray-200 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs text-gray-500">
                <tr>
                  <th className="px-2 py-2 text-left font-medium">Grade</th>
                  {parentDozen ? (
                    <th className="px-2 py-2 text-left font-medium">Dozens Sent</th>
                  ) : (
                    <>
                      <th className="px-2 py-2 text-left font-medium">Sent Qty (m)</th>
                      <th className="px-2 py-2 text-left font-medium">Dozens Received</th>
                      <th className="px-2 py-2 text-left font-medium">Metre per Dozen</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                <tr className="bg-[#fdf0d5]/40 text-xs font-semibold text-[#003049]">
                  <td className="px-2 py-2">Total</td>
                  {parentDozen ? (
                    <td className="px-2 py-2">{fmtNum(totalDozens)} dozen of {fmtNum(available)}</td>
                  ) : (
                    <>
                      <td className="px-2 py-2">{fmtNum(totalSent)}m of {fmtNum(available)}m</td>
                      <td className="px-2 py-2">{fmtNum(totalDozens)} dozen</td>
                      <td className="px-2 py-2">{totalPerDozen == null ? '—' : fmtNum(totalPerDozen)}</td>
                    </>
                  )}
                </tr>
                {lines.map((l) => {
                  const perDozen = parentDozen ? null : metresPerDozen(l.sent_qty, l.received_dozens);
                  return (
                    <tr key={l.key}>
                      {/* The grade is fixed on a new challan. On an edit it stays
                          a choice, so a line raised under the wrong grade can be
                          corrected where it stands. */}
                      <td className="px-2 py-1.5">
                        {isEdit ? (
                          <select
                            value={l.challan_type}
                            onChange={e => setLine(l.key, { challan_type: e.target.value })}
                            className={cellInputCls}
                          >
                            <option value="">Select...</option>
                            {CHALLAN_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                          </select>
                        ) : (
                          <span className="text-gray-700">{l.challan_type}</span>
                        )}
                      </td>
                      {parentDozen ? (
                        <td className="px-2 py-1.5">
                          <input
                            type="number" min={0.01} step="0.01"
                            value={l.sent_dozens}
                            placeholder="0"
                            onChange={e => setLine(l.key, { sent_dozens: e.target.value })}
                            className={cellInputCls}
                          />
                        </td>
                      ) : (
                        <>
                          <td className="px-2 py-1.5">
                            <input
                              type="number" min={0.01} step="0.01"
                              value={l.sent_qty}
                              placeholder="0"
                              onChange={e => setLine(l.key, { sent_qty: e.target.value })}
                              className={cellInputCls}
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            <input
                              type="number" min={0.01} step="0.01"
                              value={l.received_dozens}
                              placeholder="0"
                              onChange={e => setLine(l.key, { received_dozens: e.target.value })}
                              className={cellInputCls}
                            />
                          </td>
                          <td className="px-2 py-1.5">
                            {/* The yield of this line alone — metres sent over
                                the dozens they came back as. Worked out, never
                                typed. */}
                            <input
                              value={perDozen == null ? '' : fmtNum(perDozen)}
                              disabled
                              className={`${cellInputCls} bg-gray-50 text-gray-500`}
                            />
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-gray-400">
            {parentDozen
              ? `From ${sourceStage} on the goods are counted in dozens: the dozens sent are what the next stage receives.`
              : 'Each grade filled in becomes its own lot at Stitching; leave a grade empty if none was sent. Metre per Dozen is the metres sent divided by the dozens that came back.'}
          </p>
        </div>
        )}

        {/* What is left on the lot after this challan, and what to do about a
            difference (113) -- decided once, on the challan that raises it. */}
        {!isEdit && choice && (
          <ChallanDifference
            diff={diff}
            available={available}
            unit={unit}
            action={diffAction}
            setAction={setDiffTick}
            reason={diffReason}
            setReason={setDiffReason}
          />
        )}
        {isEdit && challan?.rollover_reason && (
          <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-4 py-3 text-sm">
            <span className="font-medium text-amber-800">Rolled over</span>
            <span className="text-gray-600"> when this challan was entered — {challan.rollover_reason}</span>
          </div>
        )}

        {/* The rest of the header, set off by a light rule: what the stage
            cost, and the hand-over fields a warehouse or a sale asks for. */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-gray-100 pt-4">
          {/* Named for the stage the goods are LEAVING: the work that was just
              done is what is being paid for. Per dozen, like every challan rate
              now, and one rate for the whole challan. */}
          <Field
            label={rateLabel}
            hint={`What ${sourceStage?.toLowerCase()} cost per ${rateUnit} — this lot's own Rate`}
          >
            <input
              type="number" min={0} step="0.01"
              value={form.process_rate}
              onChange={e => setField('process_rate', e.target.value)}
              className={inputCls}
            />
          </Field>

          {isExit && (
            <Field
              label="Outbound Bill No"
              required
              hint="Our invoice for the sale — the only handle on goods that have left"
            >
              <input
                value={form.outbound_bill_no}
                onChange={e => setField('outbound_bill_no', e.target.value)}
                className={inputCls}
                maxLength={50}
                placeholder="e.g. OB-4471"
              />
            </Field>
          )}

          {isStock && (
            <Field
              label={warehouseIncLabel(targetWarehouse)}
              required
              hint={`${targetWarehouse?.name || 'The warehouse'}'s own incoming number for this lot`}
            >
              <input
                value={form.warehouse_incoming_no}
                onChange={e => setField('warehouse_incoming_no', e.target.value)}
                className={inputCls}
                maxLength={50}
                placeholder="e.g. 4471"
              />
            </Field>
          )}

          {needsChecker && (
            <Field
              label="Checked By"
              required
              hint={isExit ? 'Who checked the goods out' : `Who received the goods at ${targetWarehouse?.name || 'the warehouse'}`}
            >
              <select
                value={form.checked_by || ''}
                onChange={e => setField('checked_by', e.target.value)}
                className={inputCls}
              >
                <option value="">Select...</option>
                {checkerOptionsFor(checkers, challan?.checked_by, challan?.checked_by_name).map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </Field>
          )}
        </div>

        {stageFieldsChanged && otherChallans > 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Also changes this lot&apos;s Stage Party / Rate and its {otherChallans} other challan{otherChallans !== 1 ? 's' : ''}.
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={saving}>{isEdit ? 'Save' : 'Send'}</Button>
        </div>
      </form>
    </Modal>
  );
}
