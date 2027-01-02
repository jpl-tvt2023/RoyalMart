require('./src/config/env');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const errorHandler = require('./src/middleware/errorHandler');
const { globalLimiter } = require('./src/middleware/rateLimit');
const { barcodeStationGate } = require('./src/middleware/barcodeStationGate');

const app = express();

// Behind Vercel / a reverse proxy: needed for Secure/SameSite=None cookies and
// for rate limiters to see the real client IP rather than the proxy's.
app.set('trust proxy', 1);

// Security headers (nosniff, frameguard, referrer-policy, HSTS, etc.).
// The SPA document's CSP is set on the static host (frontend/vercel.json).
app.use(helmet());

const allowedOrigins = (process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map(s => s.trim());

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) cb(null, true);
    else cb(new Error('Not allowed by CORS'));
  },
  credentials: true,
  // Let browsers cache the preflight (Chrome caps it at 2 h). Without it they
  // re-ask with an OPTIONS request whenever 5 s pass between calls, so every
  // Barcode Station scan on a weak warehouse 4G paid two round trips, not one.
  maxAge: 7200,
}));
app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());
app.use(globalLimiter);

app.use('/api/auth',         require('./src/routes/auth.routes'));
app.use('/api/users',        require('./src/routes/users.routes'));
app.use('/api/roles',        require('./src/routes/roles.routes'));
app.use('/api/products',     require('./src/routes/products.routes'));
app.use('/api/raw-products', require('./src/routes/rawProducts.routes'));
app.use('/api/procurement', require('./src/routes/procurement.routes'));
app.use('/api/marketplace-pos', require('./src/routes/marketplacePO.routes'));
app.use('/api/order-summary', require('./src/routes/orderSummary.routes'));
app.use('/api/rtv',          require('./src/routes/rtv.routes'));
app.use('/api/balaji-builty', require('./src/routes/balajiBuilty.routes'));
app.use('/api/lead-time',    require('./src/routes/leadTime.routes'));
app.use('/api/product-vendor-codes', require('./src/routes/productVendorCodes.routes'));
app.use('/api/couriers',     require('./src/routes/couriers.routes'));
app.use('/api/configurations', require('./src/routes/configurations.routes'));
app.use('/api/outbound-vendors', require('./src/routes/outboundVendors.routes'));
app.use('/api/outbound-pos', require('./src/routes/outboundPOs.routes'));
app.use('/api/stitching', require('./src/routes/stitching.routes'));
// Bills on receipt lots and challans (110): a picked file or a photo, kept in ROMS.
app.use('/api/bill-files', require('./src/routes/billFiles.routes'));
app.use('/api/packaging-raw-materials', require('./src/routes/packagingRawMaterials.routes'));
app.use('/api/audit-logs',   require('./src/routes/audit.routes'));
app.use('/api/integration',  require('./src/routes/integration.routes'));
// barcodeStationGate: PAUSED until further notice (2027-01-02) -- the routes it
// guards answer 503 unless BARCODE_STATION_ENABLED=true.
// Public Barcode Station (098): no user login -- its own PIN-issued device token.
app.use('/api/station',      barcodeStationGate, require('./src/routes/station.routes'));
// ...and its Admin side: the only place barcode keys can be viewed (Admin/Owner).
app.use('/api/label-batches', barcodeStationGate, require('./src/routes/labelBatches.routes'));
// Stock from the daily counts (102): results for everyone, the rest Admin/Owner.
app.use('/api/stock',        barcodeStationGate, require('./src/routes/stockReports.routes'));
// The stock rate card (109): rupees per article unit, Admin/Owner only.
app.use('/api/stock-rates',  barcodeStationGate, require('./src/routes/stockRates.routes'));
// Stock Status (114): T-1 stock against open POs, and what is in transit.
app.use('/api/stock-status', require('./src/routes/stockStatus.routes'));

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

app.use(errorHandler);

module.exports = app;
