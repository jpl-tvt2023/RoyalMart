// Screens switched off for now, without removing them.
//
// The Barcode Station is PAUSED until further notice (client, 2027-01-02): off
// unless VITE_BARCODE_STATION_ENABLED is exactly 'true' when the site is built.
// Off hides the station, and every screen whose figures come from its daily
// counts -- with no scans they would stand still while POs move on:
//   /barcode-station (+ print)  the "paused" notice, StationPaused.jsx
//   /stock, /stock/rates        gone from the menu, and go to the Dashboard
//   Stock Status                the In Hand tab; both In Transit tabs stay
//   Purchase Config             the Floors, Stock Setup and Barcode Station tabs
//   Roles & permissions         PAUSED_PERMISSIONS' rows
//
// The server has its own switch and is the one that counts:
// BARCODE_STATION_ENABLED, backend/src/middleware/barcodeStationGate.js. Turn
// both on together, and redeploy both.
export const BARCODE_STATION_ON = import.meta.env.VITE_BARCODE_STATION_ENABLED === 'true';

// Rows left out of Roles & permissions while paused. What each role holds on
// them is kept, and saved back untouched, so nobody loses access when it is on
// again.
const STATION_PERMISSIONS = ['stock', 'stock_value', 'stock_rates', 'stock_rupees', 'barcode_station_settings'];
export const PAUSED_PERMISSIONS = BARCODE_STATION_ON ? [] : STATION_PERMISSIONS;
