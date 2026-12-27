import { describe, test, expect } from 'vitest';
import {
  isStitchingLine, RECEIPT_STAGES, outstandingOf, qtyDifference, offeredQtyDiffAction,
  receiptFieldError, stageOptionsFor, defaultReceiptStage,
  emptyLine, toLineState, EMPTY_RECEIPT, NOTE_MAX, receiptIsGraded, receiptGradeTotal,
  receiptSettledDozens, receiptTakesMetres, receiptChoiceKey, fromReceiptChoiceKey,
  receiptTakesChecker,
  receiptUnitOptions, defaultReceiptUnit, receiptTypesLineQty, lineQtyOf,
  PARTY_MSG, receiptTakesParty, stagePartyOptions, lineForReceipt, receiptHasStage,
} from '../receiptFields';
import { STAGES, umKind } from '../../../utils/stitching';

const fabric = { qty: 100, received: 0, short: 0, goes_to_stitching: 1, unit_metric: 'taga' };
const packaging = { qty: 100, received: 0, short: 0 };
// A stitching item bought by the piece: made-up goods, which skip Processing.
const pieces = { qty: 1000, received: 0, short: 0, goes_to_stitching: 1, unit_metric: 'pcs' };

// The minimum a receipt needs before the fabric rules are the thing failing.
const valid = {
  received_qty: 10, unit_metric: 'taga', received_rate: 10, bill_no: 'B-1',
  incoming_no: '1', incoming_stage: 'Processing', qty_in_metres: 400, stage_party_name: 'Vicky Mhatre',
};

describe('isStitchingLine', () => {
  test('is the tick off the product master, and nothing else', () => {
    expect(isStitchingLine(fabric)).toBe(true);
    expect(isStitchingLine(pieces)).toBe(true);
    expect(isStitchingLine(packaging)).toBe(false);
    expect(isStitchingLine(null)).toBe(false);
  });
});

// 2026-12-27: Handkerchief in doz was unticked after its receipts were booked
// with a stage. Those stay lots; only new receipts follow the tick. Twin of
// STAGED_OR_TICKED_SQL in updateReceipt on the server.
describe('lineForReceipt', () => {
  const unticked = { ...pieces, goes_to_stitching: 0 };

  test('a receipt booked with a stage keeps the Stitching rules after an untick', () => {
    expect(isStitchingLine(lineForReceipt(unticked, { incoming_prefix_id: 3 }))).toBe(true);
    expect(isStitchingLine(lineForReceipt(unticked, { incoming_prefix_id: null, direct_stage: 'Third Party' }))).toBe(true);
    expect(receiptHasStage({ incoming_prefix_id: 0 })).toBe(true);
  });

  test('an add, or a receipt with no stage, follows the tick', () => {
    expect(lineForReceipt(unticked, null)).toBe(unticked);
    expect(lineForReceipt(unticked, { incoming_prefix_id: null, direct_stage: null })).toBe(unticked);
    expect(receiptHasStage(null)).toBe(false);
  });

  test('a ticked line is handed back as it is', () => {
    expect(lineForReceipt(pieces, { incoming_prefix_id: 3 })).toBe(pieces);
    expect(lineForReceipt(pieces, null)).toBe(pieces);
  });

  test('leaves the rest of the line alone', () => {
    expect(lineForReceipt(unticked, { incoming_prefix_id: 3 })).toEqual({ ...unticked, goes_to_stitching: 1 });
    expect(unticked.goes_to_stitching).toBe(0);
  });
});

describe('RECEIPT_STAGES', () => {
  // 091: goods can be bought straight into Third Party and sold on.
  test('is every stage, Third Party included', () => {
    expect(RECEIPT_STAGES).toEqual(STAGES);
    expect(stageOptionsFor().map(o => o.value)).toEqual(RECEIPT_STAGES);
  });

  // The UM decides: bought in dozens or pieces, the goods are made up and
  // skip Processing. Taga, metres or anything else may still go there.
  test('Processing is offered but disabled for goods bought in dozens or pieces', () => {
    const processing = (kind) => stageOptionsFor(kind).find(o => o.value === 'Processing');
    expect(processing(umKind('taga')).disabled).toBe(false);
    expect(processing(umKind('mtr')).disabled).toBe(false);
    expect(processing(umKind('pcs'))).toMatchObject({
      disabled: true, reason: 'Processing counts metres — goods bought in dozens or pieces cannot be received there',
    });
    expect(processing(umKind('Dzn')).disabled).toBe(true);
    expect(defaultReceiptStage(umKind('taga'))).toBe('Processing');
    expect(defaultReceiptStage(umKind('pcs'))).toBe('Stitching');
  });

  // Migration 096: the Warehouse stage is picked by warehouse, in its place in
  // the chain. Active ones only -- plus the one an edited receipt already sits
  // in, so a retired warehouse still shows rather than a blank select.
  test('the Warehouse stage is one option per warehouse', () => {
    const warehouses = [
      { id: 1, name: 'Panchal', is_active: 1 },
      { id: 2, name: 'Bhiwandi', is_active: 1 },
      { id: 3, name: 'Old Godown', is_active: 0 },
    ];
    expect(stageOptionsFor(umKind('taga'), warehouses).map(o => o.label))
      .toEqual(['Processing', 'Stitching', 'Packing', 'Panchal', 'Bhiwandi', 'Third Party']);
    expect(stageOptionsFor(umKind('taga'), warehouses, 3).map(o => o.value))
      .toContain('Warehouse:3');
    expect(stageOptionsFor(umKind('taga'), warehouses).find(o => o.label === 'Bhiwandi'))
      .toMatchObject({ value: 'Warehouse:2', stage: 'Warehouse', warehouseId: 2, disabled: false });
  });

  test("a stage choice round-trips through the select's value", () => {
    expect(receiptChoiceKey({ incoming_stage: 'Warehouse', warehouse_id: 2 })).toBe('Warehouse:2');
    expect(receiptChoiceKey({ incoming_stage: 'Packing', warehouse_id: '' })).toBe('Packing');
    expect(fromReceiptChoiceKey('Warehouse:2')).toEqual({ incoming_stage: 'Warehouse', warehouse_id: 2 });
    expect(fromReceiptChoiceKey('Packing')).toEqual({ incoming_stage: 'Packing', warehouse_id: '' });
    expect(fromReceiptChoiceKey('')).toEqual({ incoming_stage: '', warehouse_id: '' });
  });
});

describe('what a UM settles', () => {
  test('the names are read case- and space-insensitively', () => {
    expect(umKind(' Dzn ')).toBe('dozen');
    expect(umKind('Dz.')).toBe('dozen');
    expect(umKind('Mtr')).toBe('metre');
    expect(umKind('PCS')).toBe('piece');
    expect(umKind('taga')).toBeNull();
    expect(umKind('')).toBeNull();
  });

  test('a dozen UM is the count, and pieces are twelve to the dozen', () => {
    expect(receiptSettledDozens({ received_qty: 30, unit_metric: 'dz', incoming_stage: 'Stitching' }, fabric, 'dozen')).toBe(30);
    expect(receiptSettledDozens({ received_qty: 120, unit_metric: 'pcs', incoming_stage: 'Stitching' }, pieces, 'piece')).toBe(10);
    // Taga settles nothing -- the dozens are counted and typed.
    expect(receiptSettledDozens({ received_qty: 120, unit_metric: 'taga', incoming_stage: 'Stitching' }, fabric, null)).toBeNull();
    // Nothing is counted in dozens at Processing, and packaging has no stage.
    expect(receiptSettledDozens({ received_qty: 30, incoming_stage: 'Processing' }, fabric, 'dozen')).toBeNull();
    expect(receiptSettledDozens({ received_qty: 30, incoming_stage: 'Stitching' }, packaging, 'dozen')).toBeNull();
  });

  test('metres only on a stitching line, and not when bought in dozens or pieces', () => {
    expect(receiptTakesMetres(fabric, null)).toBe(true);
    expect(receiptTakesMetres(fabric, 'metre')).toBe(true);
    expect(receiptTakesMetres(fabric, 'dozen')).toBe(false);
    expect(receiptTakesMetres(pieces, 'piece')).toBe(false);
    expect(receiptTakesMetres(packaging, null)).toBe(false);
  });
});

describe('outstandingOf', () => {
  test('is the order less what arrived and what was written off', () => {
    expect(outstandingOf({ qty: 100, received: 40, short: 0 })).toBe(60);
    expect(outstandingOf({ qty: 100, received: 40, short: 10 })).toBe(50);
  });

  test('never goes negative on an over delivery', () => {
    expect(outstandingOf({ qty: 100, received: 120, short: 0 })).toBe(0);
  });

  // Figures off PO 005, which the list printed as 0.3299999999999841 and so on.
  test('carries no floating point tail', () => {
    expect(outstandingOf({ qty: 300, received: 299.67, short: 0 })).toBe(0.33);
    expect(outstandingOf({ qty: 1000, received: 999.83, short: 0 })).toBe(0.17);
    expect(outstandingOf({ qty: 200, received: 199.34, short: 0 })).toBe(0.66);
    expect(outstandingOf({ qty: 200, received: 197.09, short: 0 })).toBe(2.91);
    expect(outstandingOf({ qty: 0.3, received: 0.1, short: 0.2 })).toBe(0);
  });

  test('keeps up to 3 decimal places', () => {
    expect(outstandingOf({ qty: 10, received: 9.875, short: 0 })).toBe(0.125);
  });
});

describe('qtyDifference', () => {
  // Against what is STILL DUE, so a part delivery is not a shortfall.
  test('measures against what is still outstanding', () => {
    const line = { qty: 100, received: 40, short: 0 };
    expect(qtyDifference(60, line)).toBe(0);
    expect(qtyDifference(55, line)).toBe(-5);
    expect(qtyDifference(70, line)).toBe(10);
  });

  test('is absent until a quantity is typed', () => {
    expect(qtyDifference('', fabric)).toBeNull();
    expect(qtyDifference(null, fabric)).toBeNull();
    expect(qtyDifference('abc', fabric)).toBeNull();
  });

  test('rounds to 2dp rather than trailing float error', () => {
    expect(qtyDifference(0.3, { qty: 0.1, received: 0, short: 0 })).toBe(0.2);
  });
});

describe('offeredQtyDiffAction', () => {
  // Exactly one box is ever available, and a matching delivery offers neither.
  test('offers write-off when short and rollover when over', () => {
    expect(offeredQtyDiffAction(-5)).toBe('write_off');
    expect(offeredQtyDiffAction(5)).toBe('rollover');
  });

  test('offers nothing when the delivery matches', () => {
    expect(offeredQtyDiffAction(0)).toBeNull();
    expect(offeredQtyDiffAction(null)).toBeNull();
    // Within epsilon is a match, not a difference.
    expect(offeredQtyDiffAction(0.001)).toBeNull();
  });
});

describe('receiptFieldError', () => {
  // Billed Rate is quoted to 3 decimal places like the agreed rate on its line
  // (socks at 0.156 a piece) -- the server's wording, word for word.
  test('Billed Rate takes 3 decimal places and refuses a 4th', () => {
    expect(receiptFieldError({ ...valid, received_rate: 0.156 }, { line: fabric })).toBeNull();
    expect(receiptFieldError({ ...valid, received_rate: 0.1567 }, { line: fabric }))
      .toBe('Billed Rate can have at most 3 decimal places');
  });

  test('a fabric receipt needs a stage, a number and its metres', () => {
    expect(receiptFieldError({ ...valid, incoming_stage: '' }, { line: fabric }))
      .toMatch(/Stage is required/);
    expect(receiptFieldError({ ...valid, incoming_no: '' }, { line: fabric }))
      .toMatch(/Incoming No is required/);
    expect(receiptFieldError({ ...valid, qty_in_metres: '' }, { line: fabric }))
      .toMatch(/Qty in metres is required/);
    expect(receiptFieldError(valid, { line: fabric })).toBeNull();
  });

  // ...but it does name who checked it in: goods that never reach the
  // Stitching page are checked as they are received or never.
  test('a packaging receipt needs none of them, only a warehouse and a checker', () => {
    const bare = {
      received_qty: 10, unit_metric: 'pcs', received_rate: 10, bill_no: 'B-1', checked_by: '3', warehouse_id: '1',
    };
    expect(receiptFieldError(bare, { line: packaging })).toBeNull();
    expect(receiptFieldError({ ...bare, checked_by: '' }, { line: packaging })).toBe('Checked By is required');
    // An older receipt with no checker stored keeps taking unrelated edits.
    expect(receiptFieldError({ ...bare, checked_by: '' }, { line: packaging, requireChecker: false })).toBeNull();
  });

  // The checker's slot is after the fields before it and ahead of the qty
  // difference, as on the server.
  test('a packaging receipt reports Checked By in the server\'s slot', () => {
    const bare = { received_qty: 10, unit_metric: 'pcs', received_rate: 10, bill_no: 'B-1', checked_by: '', warehouse_id: '1' };
    expect(receiptFieldError({ ...bare, bill_no: '' }, { line: packaging })).toBe('Bill No is required');
    expect(receiptFieldError({ ...bare, process_rate: '-1' }, { line: packaging })).toMatch(/Process Rate/);
    expect(receiptFieldError({ ...bare, qty_diff_action: 'write_off' }, { line: packaging }))
      .toBe('Checked By is required');
  });

  // Every receipt carries the unit it was counted in, fabric or not. The form
  // fills it -- the article's arrival unit, else the line's (112) -- and offers
  // only those, so a blank one means a line that has no unit of its own.
  //
  // LAST of the rules, matching where the server puts it: a body missing both
  // this and something earlier must report the earlier one, because the first
  // error is the contract both sides reproduce.
  test('UM is required on every receipt, and reported last', () => {
    expect(receiptFieldError({ ...valid, unit_metric: '' }, { line: fabric }))
      .toMatch(/UM is required/);
    expect(receiptFieldError({ ...valid, unit_metric: '   ', checked_by: '3', warehouse_id: '1' }, { line: packaging }))
      .toMatch(/UM is required/);
    // Qty in metres is checked before it, so that is what comes back.
    expect(receiptFieldError({ ...valid, unit_metric: '', qty_in_metres: '' }, { line: fabric }))
      .toMatch(/Qty in metres is required/);
  });

  test('a ticked box demands a reason', () => {
    expect(receiptFieldError({ ...valid, qty_diff_action: 'write_off' }, { line: fabric }))
      .toMatch(/reason is required to write off/i);
    expect(receiptFieldError({ ...valid, qty_diff_action: 'rollover' }, { line: fabric }))
      .toMatch(/reason is required to roll over/i);
    expect(receiptFieldError(
      { ...valid, qty_diff_action: 'write_off', qty_diff_reason: 'mill short' },
      { line: fabric },
    )).toBeNull();
  });

  test('the reason is capped', () => {
    expect(receiptFieldError(
      { ...valid, qty_diff_action: 'write_off', qty_diff_reason: 'x'.repeat(301) },
      { line: fabric },
    )).toMatch(/at most 300 characters/);
  });

  // Migration 089: fabric bought in at Packing or a warehouse is typed per grade,
  // and Dozens Received is their sum -- so the total is not asked for there.
  test('Packing and a warehouse take grades instead of a dozen total', () => {
    const packed = { ...valid, incoming_stage: 'Packing', fresh_dozens: '0', second_dozens: '0', third_dozens: '0' };
    expect(receiptFieldError(packed, { line: fabric })).toBe('Enter the dozens for at least one grade');
    expect(receiptFieldError({ ...packed, second_dozens: '-1' }, { line: fabric }))
      .toBe('Second dozens must be a number >= 0');
    expect(receiptFieldError({ ...packed, fresh_dozens: '12', third_dozens: '3' }, { line: fabric })).toBeNull();
    expect(receiptGradeTotal({ fresh_dozens: '12', second_dozens: '', third_dozens: '3.5' })).toBe(15.5);
    // Stitching counts dozens but is not graded.
    expect(receiptIsGraded(fabric, 'Stitching')).toBe(false);
    expect(receiptIsGraded(fabric, 'Warehouse')).toBe(true);
    expect(receiptIsGraded(packaging, 'Warehouse')).toBe(false);
  });

  // The stage heads the form, and the server checks it first too, so it is
  // the first error a body with several omissions reports.
  test('the stage is checked first', () => {
    expect(receiptFieldError({ ...valid, incoming_stage: '', received_qty: '' }, { line: fabric }))
      .toBe('Stage is required');
    // Which warehouse is part of the stage answer -- same wording as the server.
    expect(receiptFieldError({ ...valid, incoming_stage: 'Warehouse', warehouse_id: '', received_qty: '' }, { line: fabric }))
      .toBe('Warehouse is required');
    const pc = { ...valid, unit_metric: 'pcs', qty_in_metres: '', incoming_stage: 'Processing', received_qty: '' };
    expect(receiptFieldError(pc, { line: pieces }))
      .toBe('Processing counts metres — goods bought in dozens or pieces cannot be received there');
  });

  // Migration 107: goods that never reach the Stitching page name the
  // warehouse they were received at -- in the Stage's slot, first, with the
  // stitching Warehouse stage's wording, as the server does.
  test('a packaging receipt names its warehouse, checked first', () => {
    const bare = {
      received_qty: 10, unit_metric: 'pcs', received_rate: 10, bill_no: 'B-1', checked_by: '3', warehouse_id: '',
    };
    expect(receiptFieldError(bare, { line: packaging })).toBe('Warehouse is required');
    expect(receiptFieldError({ ...bare, warehouse_id: null }, { line: packaging })).toBe('Warehouse is required');
    // Ahead of everything below it, Received Qty included.
    expect(receiptFieldError({ ...bare, received_qty: '', bill_no: '' }, { line: packaging })).toBe('Warehouse is required');
    expect(receiptFieldError({ ...bare, warehouse_id: '2' }, { line: packaging })).toBeNull();
    // A fabric receipt short of the Warehouse stage is asked no warehouse.
    expect(receiptFieldError({ ...valid, warehouse_id: '' }, { line: fabric })).toBeNull();
  });

  test('pieces ask neither metres nor a dozen count -- the UM settles it', () => {
    const pc = { ...valid, unit_metric: 'pcs', qty_in_metres: '', received_qty: 120, incoming_stage: 'Stitching' };
    expect(receiptFieldError(pc, { line: pieces })).toBeNull();
    // Graded: the grades must split the settled figure.
    const graded = { ...pc, incoming_stage: 'Packing', fresh_dozens: '8', second_dozens: '0', third_dozens: '0' };
    expect(receiptFieldError(graded, { line: pieces })).toBe('Fresh + Second + Third must add up to 10 dozen');
    expect(receiptFieldError({ ...graded, second_dozens: '2' }, { line: pieces })).toBeNull();
  });

  test('a UM in metres needs no metres typed', () => {
    const inMetres = { ...fabric, unit_metric: 'mtr' };
    expect(receiptFieldError({ ...valid, unit_metric: 'mtr', qty_in_metres: '' }, { line: inMetres })).toBeNull();
    // Received in mtr against a line ordered in taga (112): still no metres
    // typed -- Received Qty is the metres -- but the taga it counts is.
    const taga = { ...fabric, receive_unit_metric: 'mtr' };
    expect(receiptFieldError({ ...valid, unit_metric: 'mtr', qty_in_metres: '' }, { line: taga }))
      .toBe('Qty in taga is required');
    expect(receiptFieldError({ ...valid, unit_metric: 'mtr', qty_in_metres: '', line_qty: '36' }, { line: taga }))
      .toBeNull();
  });

  // The gate register's number, digits only (2026-12-19): the stage code before
  // it is never typed. Leading zeros and surrounding spaces are fine.
  test('the Incoming No is digits only, on fabric and on packaging alike', () => {
    for (const ok of ['0077', '349', ' 349 ']) {
      expect(receiptFieldError({ ...valid, incoming_no: ok }, { line: fabric })).toBeNull();
    }
    for (const bad of ['IN-1', 'PNL349', '01/july', '151 (MKC-12)', '3.5', '-1']) {
      expect(receiptFieldError({ ...valid, incoming_no: bad }, { line: fabric })).toBe('Incoming No must be a number (digits only)');
    }
    expect(receiptFieldError({ ...valid, incoming_no: 'IN-1', incoming_stage: '', qty_in_metres: '', warehouse_id: '1' }, { line: packaging }))
      .toBe('Incoming No must be a number (digits only)');
  });

  test('a sale takes no incoming number, and needs our bill and a checker', () => {
    const sale = {
      ...valid, incoming_stage: 'Third Party', incoming_no: '', fresh_dozens: '5',
      second_dozens: '0', third_dozens: '0', outbound_bill_no: '', checked_by: '',
    };
    expect(receiptFieldError({ ...sale, incoming_no: '1' }, { line: fabric }))
      .toBe('Third Party takes no Incoming No — nothing arrives there');
    expect(receiptFieldError(sale, { line: fabric }))
      .toBe('Outbound Bill No is required when sending to a third party');
    expect(receiptFieldError({ ...sale, outbound_bill_no: 'OB-1' }, { line: fabric }))
      .toBe('Checked By is required');
    expect(receiptFieldError({ ...sale, outbound_bill_no: 'OB-1', checked_by: '3' }, { line: fabric })).toBeNull();
  });

  // Goods received straight into a warehouse are checked in by a Warehouse
  // POC, as a challan into one is. Nowhere else on the chain is it asked.
  test('a warehouse needs a checker, and no stage before it does', () => {
    const panchal = {
      ...valid, incoming_stage: 'Warehouse', warehouse_id: '1',
      fresh_dozens: '5', second_dozens: '0', third_dozens: '0', checked_by: '',
    };
    expect(receiptFieldError(panchal, { line: fabric })).toBe('Checked By is required');
    expect(receiptFieldError({ ...panchal, checked_by: '3' }, { line: fabric })).toBeNull();
    expect(receiptFieldError({ ...valid, incoming_stage: 'Stitching', received_dozens: '5', checked_by: '' },
      { line: fabric })).toBeNull();
  });

  test('receiptTakesChecker: always off the Stitching page, a warehouse and Third Party on it', () => {
    for (const stage of STAGES) {
      expect(receiptTakesChecker(fabric, stage)).toBe(stage === 'Warehouse' || stage === 'Third Party');
    }
    for (const stage of ['', null, ...STAGES]) {
      expect(receiptTakesChecker(packaging, stage)).toBe(true);
    }
  });

  // Free text, last of all, in the slot the server gives it.
  test('the note is optional and capped', () => {
    expect(EMPTY_RECEIPT.note).toBe('');
    expect(receiptFieldError({ ...valid, note: 'Two bales wet' }, { line: fabric })).toBeNull();
    expect(receiptFieldError({ ...valid, note: 'x'.repeat(NOTE_MAX + 1) }, { line: fabric }))
      .toBe('Note must be 1000 characters or less');
  });
});


// The PO detail page does not hand ReceiptModal the API row — it hands it a
// projection, and the projection is an allowlist. Anything the modal reads has
// to survive it.
//
// This exists because goes_to_stitching once did not. The API sent it, the page
// dropped it, and isFabricLine read the missing field as "not fabric" — so the
// Stage, Qty in metres and Dozens fields silently vanished on every fabric line
// while the server went on rejecting the save with "Stage is required". Nothing
// threw, and nothing in the UI said why.
describe('toLineState — the page/modal line contract', () => {
  // Shaped like a row from GET /outbound-pos/:id.
  const serverRow = {
    id: 52, po_id: 19, line_no: 1,
    category: 'Raw Material', item_name: 'Handkerchief - Bundle Fabric', variant: null,
    qty: 250, rate: 25, short: 0, received: 50, unit_metric: 'taga',
    goes_to_stitching: 1,
    flags: [], receipts: [],
    updated_by_name: 'admin', updated_at: '2026-09-13 10:00:00',
    deleted_at: null, deleted_by: null,
  };

  // THE regression. One assertion, and it is the whole bug.
  test('a fabric line is still fabric after the projection', () => {
    expect(isStitchingLine(serverRow)).toBe(true);
    expect(isStitchingLine(toLineState(serverRow))).toBe(true);
  });

  test('every field ReceiptModal reads survives', () => {
    const line = toLineState(serverRow);
    for (const key of ['category', 'item_name', 'variant', 'qty', 'rate',
      'received', 'short', 'unit_metric', 'goes_to_stitching', 'id']) {
      expect(line).toHaveProperty(key);
    }
    expect(line.goes_to_stitching).toBe(1);
    expect(line.unit_metric).toBe('taga');
  });

  test('a non-fabric line reads as non-fabric rather than as missing', () => {
    const line = toLineState({ ...serverRow, goes_to_stitching: 0 });
    expect(line.goes_to_stitching).toBe(0);
    expect(isStitchingLine(line)).toBe(false);
  });

  // A row written before the flag existed must read as non-fabric, not NaN.
  test('an absent flag defaults rather than propagating undefined', () => {
    const { goes_to_stitching, ...withoutFlag } = serverRow;
    expect(goes_to_stitching).toBe(1);
    expect(toLineState(withoutFlag).goes_to_stitching).toBe(0);
  });

  // The two shapes feed the same grid and the same modal, so a field added to
  // one and not the other is the next instance of this bug.
  test('emptyLine and toLineState agree on their fields', () => {
    expect(Object.keys(toLineState(serverRow)).sort())
      .toEqual(Object.keys(emptyLine()).sort());
  });
});

// Migration 112: a receipt may be counted in the unit the goods ARRIVE in --
// Socks in pcs against a line ordered in doz, fabric in mtr against Taga -- and
// the line goes on counting in its own unit. Twins of receiptUnitsFor and
// lineQtyFor on the server.
describe('receipts in the unit the goods arrive in', () => {
  const socks = { qty: 300, received: 0, short: 0, unit_metric: 'doz', receive_unit_metric: 'pcs' };
  const bundle = { ...fabric, qty: 348, receive_unit_metric: 'mtr' };

  test('the arrival unit is offered first, and is where a new receipt starts', () => {
    expect(receiptUnitOptions(socks)).toEqual(['pcs', 'doz']);
    expect(defaultReceiptUnit(socks)).toBe('pcs');
    // No arrival unit: the line's alone, as before.
    expect(receiptUnitOptions(fabric)).toEqual(['taga']);
    expect(defaultReceiptUnit(fabric)).toBe('taga');
    // An edited receipt keeps its own unit on offer, once.
    expect(receiptUnitOptions(fabric, 'mtr')).toEqual(['taga', 'mtr']);
    expect(receiptUnitOptions(socks, 'PCS')).toEqual(['pcs', 'doz']);
  });

  test('pieces against dozens are worked out; metres against taga are typed', () => {
    expect(receiptTypesLineQty({ unit_metric: 'pcs' }, socks)).toBe(false);
    expect(lineQtyOf({ unit_metric: 'pcs', received_qty: '3600' }, socks)).toBe(300);
    expect(lineQtyOf({ unit_metric: 'pcs', received_qty: '3605' }, socks)).toBe(300.42);
    expect(receiptTypesLineQty({ unit_metric: 'mtr' }, bundle)).toBe(true);
    expect(lineQtyOf({ unit_metric: 'mtr', received_qty: '3075', line_qty: '36' }, bundle)).toBe(36);
    expect(lineQtyOf({ unit_metric: 'mtr', received_qty: '3075', line_qty: '' }, bundle)).toBeNull();
    // In the line's own unit, in any casing, the quantity is the figure.
    expect(receiptTypesLineQty({ unit_metric: 'DOZ' }, socks)).toBe(false);
    expect(lineQtyOf({ unit_metric: 'DOZ', received_qty: '250' }, socks)).toBe(250);
  });

  test("the Qty difference is measured in the line's unit", () => {
    expect(qtyDifference(lineQtyOf({ unit_metric: 'pcs', received_qty: '3600' }, socks), socks)).toBe(0);
    expect(qtyDifference(lineQtyOf({ unit_metric: 'pcs', received_qty: '3000' }, socks), socks)).toBe(-50);
  });

  // Straight after Received Qty, the server's slot: a body missing the Taga and
  // the Bill No reports the Taga; one missing the quantity reports that first.
  test('Qty in <line unit> is asked straight after Received Qty', () => {
    const body = { ...valid, unit_metric: 'mtr', qty_in_metres: '', line_qty: '' };
    expect(receiptFieldError({ ...body, bill_no: '' }, { line: bundle })).toBe('Qty in taga is required');
    expect(receiptFieldError({ ...body, received_qty: '' }, { line: bundle })).toBe('Received Qty is required');
    expect(receiptFieldError({ ...body, line_qty: '0' }, { line: bundle })).toBe('Qty in taga must be a number > 0');
    // Socks in pcs: nothing extra to type.
    const pcs = { received_qty: 3600, unit_metric: 'pcs', received_rate: 30.75, bill_no: 'B-1', checked_by: '3', warehouse_id: '1' };
    expect(receiptFieldError(pcs, { line: socks })).toBeNull();
  });

  test('the line carries its arrival unit to the modal', () => {
    expect(toLineState({ id: 1, category: 'Raw Material', item_name: 'Socks', unit_metric: 'doz', receive_unit_metric: 'pcs' })
      .receive_unit_metric).toBe('pcs');
    expect(toLineState({ id: 1, category: 'Raw Material', item_name: 'Socks', unit_metric: 'doz' })
      .receive_unit_metric).toBeNull();
  });
});

// THE STAGE PARTY (115): who holds the goods at Processing, Stitching or
// Packing, and whose Inc No code prints before the number. Twin of
// receiptPartyCheck in outboundPOs.controller.js -- same slot, same messages.
describe('the Stage Party on a receipt', () => {
  const parties = [
    { name: 'Vicky Mhatre', inc_code: 'VM', is_active: 1, uses: ['Packing', 'Processing'] },
    { name: 'Alok Dying', inc_code: null, is_active: 1, uses: ['Processing'] },
    { name: 'Old Hands', inc_code: 'OH', is_active: 0, uses: ['Processing'] },
    { name: 'Mahakali creation', inc_code: 'MKC', is_active: 1, uses: ['Stitching'] },
  ];
  const party = (over = {}) => ({ parties, stored: null, stageMoved: false, ...over });

  test('is asked only at the job-work stages of a stitching line', () => {
    expect(receiptTakesParty(fabric, 'Processing')).toBe(true);
    expect(receiptTakesParty(fabric, 'Packing')).toBe(true);
    expect(receiptTakesParty(fabric, 'Warehouse')).toBe(false);
    expect(receiptTakesParty(fabric, 'Third Party')).toBe(false);
    expect(receiptTakesParty(packaging, 'Processing')).toBe(false);
  });

  test('is checked straight after the stage, before Received Qty', () => {
    expect(receiptFieldError({ ...valid, stage_party_name: '', received_qty: '' }, { line: fabric }))
      .toBe(PARTY_MSG.required);
  });

  test('must be a known, active party tagged for the stage, with an Inc No code', () => {
    const at = (name, stage = 'Processing') =>
      receiptFieldError({ ...valid, incoming_stage: stage, stage_party_name: name }, { line: fabric, party: party() });
    expect(at('Vicky Mhatre')).toBeNull();
    expect(at('vicky mhatre')).toBeNull();
    expect(at('Nobody')).toBe(PARTY_MSG.notFound);
    expect(at('Old Hands')).toBe('Old Hands is no longer active — pick another party');
    expect(at('Mahakali creation')).toBe('Mahakali creation does not work at Processing');
    expect(at('Alok Dying'))
      .toBe('Alok Dying has no Inc No code — set one in Admin → Purchase Config → Stitching Parties');
  });

  test('the party an edited receipt already holds is not judged again, unless the stage moves', () => {
    const body = { ...valid, stage_party_name: 'Old Hands' };
    expect(receiptFieldError(body, { line: fabric, party: party({ stored: 'Old Hands' }) })).toBeNull();
    expect(receiptFieldError(body, { line: fabric, party: party({ stored: 'Old Hands', stageMoved: true }) }))
      .toBe('Old Hands is no longer active — pick another party');
  });

  test('only "required" is judged while the list is still loading', () => {
    expect(receiptFieldError({ ...valid, stage_party_name: 'Nobody' }, { line: fabric })).toBeNull();
  });

  test('the dropdown offers active parties tagged for the stage, plus the one already held', () => {
    expect(stagePartyOptions(parties, 'Processing').map(p => p.name)).toEqual(['Vicky Mhatre', 'Alok Dying']);
    expect(stagePartyOptions(parties, 'Processing', 'Old Hands').map(p => p.name))
      .toEqual(['Vicky Mhatre', 'Alok Dying', 'Old Hands']);
    expect(stagePartyOptions(null, 'Processing', 'Gone Co').map(p => p.name)).toEqual(['Gone Co']);
  });

  test("the messages are the server's, verbatim", () => {
    expect(PARTY_MSG.onlyAt).toBe('A Stage Party applies only at Processing, Stitching or Packing');
    expect(PARTY_MSG.locked).toBe('This lot has challans out of it — change its Stage Party on the Stitching page');
  });
});
