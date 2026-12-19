import { Loader2, X } from 'lucide-react';

// The bills still being sent, or that failed, from useBillQueue.
export default function BillQueueList({ queue, onDismiss }) {
  if (!queue.length) return null;
  return (
    <ul className="space-y-1.5">
      {queue.map((q) => (
        <li key={q.key} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${q.state === 'failed' ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-gray-50'}`}>
          {q.state === 'sending' ? <Loader2 size={16} className="animate-spin text-gray-400 shrink-0" /> : <X size={16} className="text-red-500 shrink-0" />}
          <span className="truncate flex-1">
            {q.name}
            {q.state === 'sending' && <span className="text-gray-400"> · {Math.round((q.progress || 0) * 100)}%</span>}
            {q.state === 'failed' && <span className="block text-xs text-red-600 whitespace-normal">{q.error}</span>}
          </span>
          {q.state === 'failed' && (
            <button type="button" onClick={() => onDismiss(q.key)} className="text-xs text-gray-500 hover:text-gray-700">Dismiss</button>
          )}
        </li>
      ))}
    </ul>
  );
}
