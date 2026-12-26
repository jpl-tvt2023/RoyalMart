import api from './axios';

// Bills on outbound lots (backend routes/billFiles.routes.js). src is the
// Stitching page's lot type: 'receipt' or 'entry' (a challan line). A bill may
// cover several lots of one kind on one PO.

// The bills on one lot, each with also_on: the other lots of its PO it is on.
export async function listBillFiles(src, id) {
  const { data } = await api.get(`/bill-files/${src}/${id}`);
  return data;
}

// The prepared file (utils/billFiles.js prepareFile) is the request body.
// also: other lots of the same kind on the same PO it goes on too, as [{ src, id }].
export async function uploadBillFile(src, id, { blob, name, gzip, originalSize, also = [] }, onProgress) {
  const params = { name };
  if (gzip) params.gzip = '1';
  if (originalSize) params.original_size = originalSize;
  if (also.length) params.also = also.map((a) => `${a.src}:${a.id}`).join(',');
  const { data } = await api.post(`/bill-files/${src}/${id}`, blob, {
    params,
    headers: { 'Content-Type': 'application/octet-stream' },
    onUploadProgress: onProgress ? (e) => onProgress(e.total ? e.loaded / e.total : 0) : undefined,
  });
  return data;
}

// Puts a bill already on one lot onto others: { added, skipped }.
export async function shareBillFile(fileId, lots) {
  const { data } = await api.post(`/bill-files/file/${fileId}/share`, { lots: lots.map(({ src, id }) => ({ src, id })) });
  return data;
}

// src narrows to one kind; forLot ("entry:12") to the lots that may share a
// bill with that one -- for a challan, only those sent out of the same lot.
const poParams = (src, forLot) => ({ ...(src ? { src } : {}), ...(forLot ? { for: forLot } : {}) });

// The lots of a PO that can take a bill (receipts first, then challan lines in
// chain order), each with its stage and bill count.
export async function listPoLots(poId, src, forLot) {
  const { data } = await api.get(`/bill-files/po/${poId}/lots`, { params: poParams(src, forLot) });
  return data;
}

// Each distinct bill on a PO's lots once, with the lots it is on.
export async function listPoBills(poId, src, forLot) {
  const { data } = await api.get(`/bill-files/po/${poId}/files`, { params: poParams(src, forLot) });
  return data;
}

// The file itself, as a Blob (the request carries the login, so an <img src>
// or a plain link could not fetch it).
export async function fetchBillFile(fileId) {
  const { data } = await api.get(`/bill-files/file/${fileId}`, { responseType: 'blob' });
  return data;
}

// Off this lot -- or, with all, off every lot of the PO it is on.
export async function removeBillFile(fileId, { all = false } = {}) {
  const { data } = await api.delete(`/bill-files/file/${fileId}`, { params: all ? { all: '1' } : {} });
  return data;
}
