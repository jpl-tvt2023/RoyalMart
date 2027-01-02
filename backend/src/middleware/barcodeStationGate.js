// The Barcode Station switch (client, 2027-01-02: paused until further notice).
//
// OFF unless BARCODE_STATION_ENABLED is exactly 'true'. Off closes the station
// (/api/station), its Admin side (/api/label-batches, its settings) and
// everything whose figures come from the daily counts -- stock, stock value,
// stock rates, In Hand, Floors, Stock Setup -- because with no scans they would
// stand still at the last count while POs move on. Nothing is deleted: batches,
// keys, counts, rates, minimums and the PIN all wait in the database.
//
// The frontend has its own switch, VITE_BARCODE_STATION_ENABLED
// (frontend/src/utils/features.js). Turn both on together, and redeploy both.
//
// 503 on purpose: a station page left open keeps its unsent scans on a 5xx,
// where a 400 would drop them and a 401 sign it out (StockCountPanel). On
// /api/station it is answered before any database read, so phones left
// retrying cost nothing.
const PAUSED = {
  message: 'The Barcode Station and stock counts are paused until further notice',
  code: 'BARCODE_STATION_PAUSED',
};

// Read on every request, not at load, so a test can switch it.
const barcodeStationOn = () => process.env.BARCODE_STATION_ENABLED === 'true';

function barcodeStationGate(req, res, next) {
  if (!barcodeStationOn()) return res.status(503).json(PAUSED);
  next();
}

module.exports = { barcodeStationGate, barcodeStationOn, PAUSED };
