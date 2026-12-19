import { useRef, useState } from 'react';
import { uploadBillFile } from '../../api/billFiles.api';
import { prepareFile, reasonOf } from '../../utils/billFiles';

/**
 * Bills being sent, one after another so they are listed in the order added:
 * { queue, send, dismiss }. Each queued file is { key, name, state:
 * 'sending'|'failed', progress, error }; one that goes in leaves the queue.
 *
 * send(files, { src, id, also }) prepares each File (a photo shrunk, a PDF
 * compressed) and puts it on lot src/id and on each `also` lot. It resolves,
 * once these files are done, to { added: [response], failed: [{ name, error }] }.
 */
export function useBillQueue() {
  const [queue, setQueue] = useState([]);
  const chain = useRef(Promise.resolve());

  const send = (files, { src, id, also = [] }) => {
    const items = [...(files || [])].map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file }));
    if (!items.length) return Promise.resolve({ added: [], failed: [] });
    setQueue((q) => [...q, ...items.map(({ key, file }) => ({ key, name: file.name, state: 'sending', progress: 0, error: null }))]);
    const run = chain.current.then(async () => {
      const added = [];
      const failed = [];
      for (const item of items) {
        const patch = (p) => setQueue((q) => q.map((x) => (x.key === item.key ? { ...x, ...p } : x)));
        try {
          const ready = await prepareFile(item.file);
          added.push(await uploadBillFile(src, id, { ...ready, also }, (progress) => patch({ progress })));
          setQueue((q) => q.filter((x) => x.key !== item.key));
        } catch (err) {
          const error = reasonOf(err);
          failed.push({ name: item.file.name, error });
          patch({ state: 'failed', error });
        }
      }
      return { added, failed };
    });
    chain.current = run.catch(() => {});
    return run;
  };

  const dismiss = (key) => setQueue((q) => q.filter((x) => x.key !== key));

  return { queue, send, dismiss };
}
