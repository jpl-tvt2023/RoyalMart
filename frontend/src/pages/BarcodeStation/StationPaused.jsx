import { useEffect } from 'react';
import { PauseCircle } from 'lucide-react';
import { saveQueue } from '../../utils/scanQueue';

// What /barcode-station shows while the station is paused (utils/features.js),
// in the PinScreen look. Public, like the station, and it calls no API.
//
// It also empties this device's unsent scans: the server puts a scan into the
// count of the day it ARRIVES, so ones left over from before the pause would
// be counted as stock on the day the station comes back.
export default function StationPaused() {
  useEffect(() => { saveQueue([]); }, []);

  return (
    <div className="min-h-screen bg-[#fdf0d5] flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <img src="/logo-wordmark.png" alt="Royal Mart" className="h-16 w-auto object-contain mx-auto mb-4 rounded-lg shadow-lg" />
          <p className="text-[#003049]/60 mt-1">Barcode Station</p>
        </div>

        <div className="bg-white rounded-2xl shadow-xl p-8 border border-[#003049]/10">
          <h1 className="text-xl font-semibold text-[#003049] mb-2 flex items-center gap-2">
            <PauseCircle size={20} /> The Barcode Station is paused
          </h1>
          <p className="text-sm text-gray-600">
            Label printing and stock counting are stopped until further notice. There is nothing to scan or print for now.
          </p>
        </div>

        <p className="text-center text-xs text-[#003049]/40 mt-6">Royal Mart ROMS — Barcode Station</p>
      </div>
    </div>
  );
}
