const request = require('supertest');
const app = require('../app');
const { PAUSED } = require('../src/middleware/barcodeStationGate');

// The Barcode Station is paused until further notice (2027-01-02): without
// BARCODE_STATION_ENABLED=true, the station and everything that reads its
// counts answer 503, and the rest of the portal carries on. .env.test turns it
// on for the other suites; here it is switched per test.

const SWITCH = 'BARCODE_STATION_ENABLED';
const before = process.env[SWITCH];
let adminToken;

const GATED = [
  ['post', '/api/station/session'],
  ['get', '/api/station/options'],
  ['get', '/api/station/keys/12345678'],
  ['get', '/api/station/batches'],
  ['post', '/api/station/batches'],
  ['post', '/api/station/batches/1/print'],
  ['post', '/api/station/batches/1/generate'],
  ['get', '/api/station/counts/today'],
  ['post', '/api/station/counts/today/scans'],
  ['get', '/api/label-batches'],
  ['get', '/api/label-batches/1/keys'],
  ['post', '/api/label-batches/1/print'],
  ['get', '/api/stock/summary'],
  ['get', '/api/stock/value'],
  ['get', '/api/stock/keys'],
  ['get', '/api/stock-rates'],
  ['post', '/api/stock-rates/bulk'],
  ['put', '/api/stock-rates/1'],
  ['get', '/api/stock-status/in-hand'],
  ['get', '/api/configurations/floors'],
  ['post', '/api/configurations/floors'],
  ['patch', '/api/configurations/floors/1'],
  ['delete', '/api/configurations/floors/1'],
  ['get', '/api/configurations/stock-setup'],
  ['patch', '/api/configurations/stock-setup'],
  ['get', '/api/configurations/barcode-station'],
  ['put', '/api/configurations/barcode-station'],
];

const call = (method, path) => {
  const req = request(app)[method](path).set('Authorization', `Bearer ${adminToken}`);
  return method === 'get' ? req : req.send({});
};

beforeAll(async () => {
  const res = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'RoyalMart#Admin24' });
  expect(res.status).toBe(200);
  adminToken = res.body.accessToken;
});

afterAll(() => {
  if (before === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = before;
});

describe('paused', () => {
  beforeEach(() => { delete process.env[SWITCH]; });

  test.each(GATED)('%s %s answers 503, even to an Admin', async (method, path) => {
    const res = await call(method, path);
    expect(res.status).toBe(503);
    expect(res.body).toEqual(PAUSED);
  });

  test('only exactly "true" turns it on', async () => {
    for (const value of ['', 'false', '0', '1', 'TRUE', 'yes']) {
      process.env[SWITCH] = value;
      expect((await call('get', '/api/stock/summary')).status).toBe(503);
    }
  });

  test('the Admin-only settings still turn away a caller with no login', async () => {
    expect((await request(app).get('/api/configurations/barcode-station')).status).toBe(401);
  });

  test.each([
    '/api/stock-status/in-transit/stitching',
    '/api/stock-status/in-transit/purchase-orders',
    '/api/configurations/warehouses',
    '/api/configurations/stitching-parties',
    '/api/procurement/defaults',
    '/api/packaging-raw-materials',
    '/api/outbound-pos',
  ])('%s carries on', async (path) => {
    expect((await call('get', path)).status).toBe(200);
  });
});

describe('switched on', () => {
  beforeEach(() => { process.env[SWITCH] = 'true'; });

  test('the station asks for its PIN again', async () => {
    const res = await request(app).get('/api/station/options');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('NO_SESSION');
  });

  test.each([
    '/api/label-batches',
    '/api/stock/summary',
    '/api/stock-rates',
    '/api/stock-status/in-hand',
    '/api/configurations/floors',
    '/api/configurations/stock-setup',
    '/api/configurations/barcode-station',
  ])('%s is back', async (path) => {
    expect((await call('get', path)).status).toBe(200);
  });
});
