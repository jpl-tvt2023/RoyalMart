const fs = require('fs');
const path = require('path');
const { parse } = require('../../src/parsers/marketplacePO');
const { gstFromParts, gstFromAmounts, storedRate } = require('../../src/parsers/marketplacePO/rates');

// Every parser returns each line's rate (per unit, before tax) and GST % for
// RAMS (migration 116). The proof is the file's own printed grand total, typed
// in here from the PDF or sheet: the lines must add up to it. A rate read from
// the wrong row or column cannot.
const SAMPLES = path.join(__dirname, '..', '..', 'src', 'parsers', 'marketplacePO', 'samples');
// The files round each line to paise, so a long PO drifts by a rupee or so.
const TOLERANCE = 1.5;

const PRINTED = [
  ['Scootsy', 'scootsy/otb/7UM6PUTGKAYLEMPXL91B_CREATE_OTB_PURCHASE_ORDER_079a2915-a05c-4848-b5cf-64f8506a8d89.pdf', 63504.29],
  ['Scootsy', 'scootsy/otb/F8E4POPZG1VJYDGKA92U_CREATE_OTB_PURCHASE_ORDER_43aa0b08-36cf-4abd-b6de-7a72cd0de8eb.pdf', 4477.55],
  ['Scootsy', 'scootsy/otb/V2AVAUAAPWMAOVWXOZV6_CREATE_OTB_PURCHASE_ORDER_6eb8e9ae-9031-4ed1-a464-bdf7373f6cf3.pdf', 84.38],
  ['Scootsy', 'scootsy/otb/ZYCFGNYBTB2TI1K0OOKR_CREATE_OTB_PURCHASE_ORDER_d01527bd-3636-4240-9727-d7ae72176db6.pdf', 145896.43],
  ['Scootsy', 'scootsy/exception/QLGRP0NZIALDDSA4DPXH_CREATE_OTB_PURCHASE_ORDER_d216565b-ed8f-4ed2-b118-65f1c0a85cbd.pdf', 65997.86],
  ['Scootsy', 'scootsy/exception/W9HAVP2OUIGMIF0EH1KG_CREATE_OTB_PURCHASE_ORDER_a49d03ac-bd14-4640-8f5d-ef662a254a78.pdf', 143185.25],
  ['Scootsy', 'scootsy/legacy/CRPL-1N95098103-GCAPO52697.pdf', 33362.47],
  ['Scootsy', 'scootsy/legacy/CVPL-1N95098103-CHCPO343703.pdf', 68987.66],
  ['Scootsy', 'scootsy/legacy/MOKS-1N95098103-MBIPO378514.pdf', 4882.14],
  ['Scootsy', 'scootsy/legacy/PJTJ-1N95098103-KWBPO85924.pdf', 9695.25],
  ['Blinkit', 'blinkit/2273910055299.pdf', 248497],
  ['Blinkit', 'blinkit/2549710020261.pdf', 27423],
  ['Blinkit', 'blinkit/48287510013984.pdf', 30507],
  ['Blinkit', 'blinkit/49060410020933.pdf', 195928],
  ['Blinkit', 'blinkit/49990010056423.pdf', 7186],
  ['Blinkit', 'blinkit/50033210046734.pdf', 363946],
  ['Blinkit', 'blinkit/8525210028717.pdf', 100038],
  ['Zepto', 'zepto/P3909455.pdf', 127613.22],
  ['Zepto', 'zepto/P4086403.pdf', 148096.71],
  ['Zepto', 'zepto/P4088716.pdf', 315317.84],
  ['Zepto', 'zepto/P4088717.pdf', 29450.19],
  ['Zepto', 'zepto/P4088838.pdf', 153623.77],
  ['Minutes', 'Minutes/purchase_order_FCAWG08341319.xls', 58536],
  ['Minutes', 'Minutes/purchase_order_FCAWG08341637.xls', 11088],
  ['Minutes', 'Minutes/purchase_order_FPSWN08342995.xls', 5544],
  ['Minutes', 'Minutes/purchase_order_FSGWN08342370.xls', 175608],
  ['Minutes', 'Minutes/purchase_order_FSGWN08342991.xls', 33264],
];

const read = (vendor, file) => parse(vendor, fs.readFileSync(path.join(SAMPLES, file)));
const withTax = (lines) => lines.reduce((n, l) => n + l.qty * l.rate * (1 + l.gst_pct / 100), 0);

describe('the rate and GST % each parser reads', () => {
  test.each(PRINTED)('%s %s adds up to its printed grand total, %d', async (vendor, file, printed) => {
    const { lines } = await read(vendor, file);
    for (const l of lines) {
      expect(l.rate).toBeGreaterThan(0);
      expect([5, 18]).toContain(l.gst_pct);
    }
    expect(Math.abs(withTax(lines) - printed)).toBeLessThanOrEqual(TOLERANCE);
  });

  test('a Minutes PO mixing GST rates keeps each line\'s own', async () => {
    const { lines } = await read('Minutes', 'Minutes/purchase_order_FCAWG08341319.xls');
    expect(lines.filter(l => l.gst_pct === 5)).toHaveLength(12);
    expect(lines.filter(l => l.gst_pct === 18)).toHaveLength(4);
    // The Supplier Price (184) includes tax: the rate is what is left without it.
    expect(lines[0]).toMatchObject({ qty: 24, gst_pct: 5 });
    expect(lines[0].rate).toBeCloseTo(175.24, 2);
  });

  test('Myntra: the unit price before tax, and IGST', async () => {
    const { lines } = await read('Myntra', 'Myntra/STNROMXMYNT121126-00_2026-11-202730877118560781952.xlsx');
    expect(lines[0]).toMatchObject({ qty: 40, rate: 147.6, gst_pct: 5 });
  });

  test('Amazon Now prints a unit cost and no tax, so the GST % stays unknown', async () => {
    const { lines } = await read('Now', 'Now/031969eb-72f2-446c-b00a-bff5edce655d.pdf');
    expect(lines[0]).toMatchObject({ qty: 39, rate: 147.95, gst_pct: null });
    expect(lines.every(l => l.rate > 0 && l.gst_pct === null)).toBe(true);
  });
});

describe('rates.js', () => {
  test('GST from its printed parts, or unknown when one is missing', () => {
    expect(gstFromParts('2.50', '2.50', '0.00', '0.00')).toBe(5);
    expect(gstFromParts('0.0%', '18.0%')).toBe(18);
    expect(gstFromParts('2.50', '')).toBeNull();
  });

  test('GST from rounded rupees snaps to the rate it stands for', () => {
    expect(gstFromAmounts(7.86, 157.14)).toBe(5);
    expect(gstFromAmounts(0, 100)).toBe(0);
    expect(gstFromAmounts(7, 100)).toBe(7);
    expect(gstFromAmounts(5, 0)).toBeNull();
  });

  test('what is stored: a number that is not negative, or nothing', () => {
    expect(storedRate('73.4973')).toBe(73.4973);
    expect(storedRate(165 / 1.05)).toBe(157.142857);
    expect(storedRate(0)).toBe(0);
    for (const v of [undefined, null, '', 'abc', -1, NaN, Infinity]) expect(storedRate(v)).toBeNull();
  });
});
