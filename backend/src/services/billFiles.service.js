// Bills on outbound lots (migration 110): a PDF or a photo on a receipt lot
// (the vendor's bill) or a challan (the party's job-work bill), attached on the
// Stitching page, a PO's page or the receipt form. They stay in ROMS.
//
// The store is kept small three ways:
//   - the browser shrinks photos before they are sent (frontend utils/billFiles.js)
//   - a PDF is kept as gzip when that saves at least a tenth. A download
//     unpacks it to the exact bytes that were picked
//   - each distinct file is stored once (file_blobs, keyed by SHA-256), however
//     many lots it is on
// The stored bytes are split into 512 KB pieces (file_chunks), so no single
// request to the database carries a whole file.
const crypto = require('crypto');
const zlib = require('zlib');

const CHUNK_BYTES = 512 * 1024;
// What one upload may carry, after the browser's compression. Vercel refuses
// a request over 4.5 MB before it reaches ROMS.
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
// What a gzip upload may unpack to, so a small "zip bomb" can't fill memory.
const MAX_FILE_BYTES = 25 * 1024 * 1024;
// Bills on one lot: a several-page bill is a photo a page, and ten is plenty.
const MAX_PER_ROW = 10;
const NAME_MAX = 120;

const ALLOWED = 'PDFs and photos (JPG, PNG or WebP)';
const MB = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
const TOO_BIG = `A file can be at most ${MB(MAX_UPLOAD_BYTES)} after it is compressed. Save the PDF smaller (for example "Reduce file size", or print it to PDF again), or take a photo instead.`;

const fail = (status, message) => Object.assign(new Error(message), { status });
const rowsOf = async (client, sql, args = []) => (await client.execute({ sql, args })).rows;

// ------------------------------------------------------------ what a file is

const startsWith = (buf, bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);

/**
 * What a file is, from its first bytes -- never from the name or the type the
 * browser claims. { kind: 'pdf'|'image', mime } or null.
 */
function sniff(buf) {
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg' };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mime: 'image/png' };
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) return { kind: 'image', mime: 'image/webp' };
  // A PDF may have a few bytes before its header.
  if (buf.subarray(0, 1024).includes('%PDF-')) return { kind: 'pdf', mime: 'application/pdf' };
  return null;
}

// A file name fit to store and to send back in a header: no path, no control
// characters, at most NAME_MAX characters (keeping the extension).
function cleanName(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"]/g, '').trim();
  if (!base) return 'bill';
  if (base.length <= NAME_MAX) return base;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && base.length - dot <= 8 ? base.slice(dot) : '';
  return base.slice(0, NAME_MAX - ext.length) + ext;
}

function unpack(bytes) {
  try {
    return zlib.gunzipSync(bytes, { maxOutputLength: MAX_FILE_BYTES });
  } catch (err) {
    if (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
      throw fail(413, `That file unpacks to more than ${MB(MAX_FILE_BYTES)}, which ROMS doesn't take.`);
    }
    throw fail(400, 'The file arrived damaged. Try adding it again.');
  }
}

// Photos are already compressed. A PDF is kept as gzip when that saves at
// least a tenth.
function storedForm(original, sent, sentGzip, kind) {
  if (kind === 'image') return { data: original, encoding: 'none' };
  const packed = sentGzip ? sent : zlib.gzipSync(original, { level: 9 });
  return packed.length <= original.length * 0.9 ? { data: packed, encoding: 'gzip' } : { data: original, encoding: 'none' };
}

// A copy with its own memory, so the database client never sees the rest of a
// shared buffer.
const own = (view) => {
  const out = new Uint8Array(view.length);
  out.set(view);
  return out;
};

/**
 * Stores what was sent (gzip when `gzip`), once per distinct file. Run inside
 * a write transaction. Returns { blobId, kind, mime, size, sha256, reused }.
 */
async function storeBlob(tx, { bytes, gzip = false }, name) {
  if (!bytes || !bytes.length) throw fail(400, 'The file is empty');
  if (bytes.length > MAX_UPLOAD_BYTES) throw fail(413, TOO_BIG);
  const original = gzip ? unpack(bytes) : bytes;
  if (!original.length) throw fail(400, 'The file is empty');
  const type = sniff(original);
  if (!type) throw fail(415, `A bill can be one of ${ALLOWED}. "${name}" isn't one of them.`);
  const sha256 = crypto.createHash('sha256').update(original).digest('hex');

  const [have] = await rowsOf(tx, 'SELECT id, size FROM file_blobs WHERE sha256 = ?', [sha256]);
  if (have) return { blobId: Number(have.id), ...type, size: Number(have.size), sha256, reused: true };

  const { data, encoding } = storedForm(original, bytes, gzip, type.kind);
  const r = await tx.execute({
    sql: 'INSERT INTO file_blobs (sha256, mime, size, stored_size, encoding) VALUES (?, ?, ?, ?, ?)',
    args: [sha256, type.mime, original.length, data.length, encoding],
  });
  const blobId = Number(r.lastInsertRowid);
  for (let at = 0, seq = 0; at < data.length; at += CHUNK_BYTES, seq += 1) {
    await tx.execute({
      sql: 'INSERT INTO file_chunks (blob_id, seq, data) VALUES (?, ?, ?)',
      args: [blobId, seq, own(data.subarray(at, at + CHUNK_BYTES))],
    });
  }
  return { blobId, ...type, size: original.length, sha256, reused: false };
}

/**
 * One file's bytes, unpacked to exactly what was picked:
 * { id, name, kind, mime, size, body } -- or null if there is no such file,
 * or it was removed.
 */
async function readFile(client, id) {
  const [f] = await rowsOf(client, `SELECT f.id, f.file_name, f.kind, f.blob_id, b.mime, b.size, b.stored_size, b.encoding
                                      FROM outbound_bill_files f JOIN file_blobs b ON b.id = f.blob_id
                                     WHERE f.id = ? AND f.deleted_at IS NULL`, [Number(id) || 0]);
  if (!f) return null;
  const pieces = [];
  const count = Math.ceil(Number(f.stored_size) / CHUNK_BYTES);
  for (let seq = 0; seq < count; seq += 1) {
    const [c] = await rowsOf(client, 'SELECT data FROM file_chunks WHERE blob_id = ? AND seq = ?', [f.blob_id, seq]);
    if (!c) throw new Error(`Bill file ${f.id}: piece ${seq} of blob ${f.blob_id} is missing`);
    pieces.push(Buffer.from(c.data));
  }
  const stored = Buffer.concat(pieces);
  return {
    id: Number(f.id),
    name: f.file_name,
    kind: f.kind,
    mime: f.mime,
    size: Number(f.size),
    body: f.encoding === 'gzip' ? zlib.gunzipSync(stored, { maxOutputLength: MAX_FILE_BYTES }) : stored,
  };
}

// Sends a file read by readFile. inline shows it in the browser (a PDF or a
// photo opens in a tab), else it downloads.
function sendFile(res, file, { inline = true } = {}) {
  const ascii = file.name.replace(/[^\x20-\x7e]/g, '_');
  res.set('Content-Type', file.mime);
  res.set('Content-Length', String(file.body.length));
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  res.set('Cache-Control', 'private, no-store');
  res.send(file.body);
}

module.exports = {
  CHUNK_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_FILE_BYTES,
  MAX_PER_ROW,
  TOO_BIG,
  fail,
  sniff,
  cleanName,
  storeBlob,
  readFile,
  sendFile,
};
