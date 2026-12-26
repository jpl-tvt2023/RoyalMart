import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera, Check, Flashlight, FlashlightOff, ImagePlus, RotateCcw, SwitchCamera, TriangleAlert, Upload, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { cameraErrorText, photoName } from '../../utils/billFiles';
import { looksBlurry } from '../../utils/sharpness';

// The camera for a paper bill, built for a phone first (client, 2026-12-20:
// "if we are using the camera to click pictures for attachment ... it should
// be mobile friendly", in ROMS and RAMS alike). ROMS and RAMS share ONE camera
// design -- RAMS's is frontend/src/components/files/CameraDialog.jsx -- so a
// change to the layout or the behaviour below goes in both:
//   - full screen on a phone or tablet, a dialog on a PC
//   - the picture between a top bar (close, title, torch, switch camera) and
//     a bottom bar in thumb reach (a big round shutter); on a phone held
//     sideways the bar moves to the right
//   - each shot shown big to check (a tap zooms to full size, a hint says when
//     it looks blurry) before it is used
//   - the camera stops when the tab is hidden and starts again on return
//   - the phone's Back closes the camera, not the page
//   - where the camera can't open in the page, the phone's own camera app
//     (an <input capture>, which needs no permission from the page)
// What ROMS keeps of its own: one photo per page, each sent as it is kept.

// The back camera, at the most a phone gives up to 1920 on the long side: a
// bill's small print stays readable, and the photo is shrunk before it is sent.
const VIDEO = { width: { ideal: 1920 }, height: { ideal: 1080 } };
const JPEG_QUALITY = 0.92;
// Full screen on a phone or a tablet, a dialog on a PC.
const FULL_QUERY = '(max-width: 639px), (pointer: coarse)';

function useFullScreen() {
  const [full, setFull] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(FULL_QUERY).matches));
  useEffect(() => {
    const mq = window.matchMedia?.(FULL_QUERY);
    if (!mq?.addEventListener) return undefined;
    const changed = () => setFull(mq.matches);
    mq.addEventListener('change', changed);
    return () => mq.removeEventListener('change', changed);
  }, []);
  return full;
}

const ROUND = 'inline-flex items-center justify-center w-11 h-11 rounded-full bg-black/40 text-white hover:bg-black/60 disabled:opacity-40';
const PILL = 'inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-full text-sm font-medium disabled:opacity-40';

/**
 * Take photos of a bill, one per page. onPhoto(file, { more }) gets each photo
 * as it is used (a JPEG File), so a several-page bill is sent a page at a time;
 * `more` says the person is taking another page straight after.
 * onUploadInstead(), when given, is offered where the camera won't open.
 */
export default function BillCameraModal({ onPhoto, onClose, onUploadInstead }) {
  const full = useFullScreen();
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const appInputRef = useRef(null);
  const shutterRef = useRef(null);
  const [phase, setPhase] = useState('opening'); // opening | live | shot | paused | error
  const [error, setError] = useState('');
  const [shot, setShot] = useState(null); // { file, url, blurry }
  const [zoom, setZoom] = useState(false);
  const [added, setAdded] = useState(0);
  const [cameras, setCameras] = useState([]);
  const [cameraId, setCameraId] = useState(null);
  const [torch, setTorch] = useState(null); // null: none; else { on }
  const [opened, setOpened] = useState({ n: 0, deviceId: null }); // bumped to open the camera (again)
  // The latest handlers, for listeners set up once.
  const latest = useRef({});
  useEffect(() => { latest.current = { onClose, phase }; });

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // Open the camera: the back one, or the one switched to.
  useEffect(() => {
    let stopped = false;
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw Object.assign(new Error('no camera'), { name: window.isSecureContext ? 'NotFoundError' : 'SecurityError' });
        }
        const which = opened.deviceId ? { deviceId: { exact: opened.deviceId } } : { facingMode: { ideal: 'environment' } };
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...which, ...VIDEO } });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          try { await video.play(); } catch { /* a tap on the video starts it */ }
        }
        if (stopped) return;
        const track = stream.getVideoTracks()[0];
        setCameraId(track?.getSettings?.().deviceId || opened.deviceId || null);
        setTorch(track?.getCapabilities?.().torch ? { on: false } : null);
        setPhase((p) => (p === 'shot' ? p : 'live'));
        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          if (!stopped) setCameras(all.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d) => d.deviceId));
        } catch { /* no switch button */ }
      } catch (err) {
        if (stopped) return;
        stopStream(); // no camera light behind an error message
        setError(cameraErrorText(err));
        setPhase('error');
      }
    })();
    return () => {
      stopped = true;
      stopStream();
    };
  }, [opened]);

  // A hidden tab keeps the camera light on for nothing: stop it, and start it
  // again when the tab is back. A shot being checked stays.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        if (['opening', 'live'].includes(latest.current.phase)) setPhase('paused');
        stopStream();
      } else if (latest.current.phase === 'paused' || latest.current.phase === 'shot') {
        setOpened((o) => ({ ...o, n: o.n + 1 }));
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // The phone's Back closes the camera, not the page: an entry of our own
  // (same URL, so the router sees no change) that Back takes off. Closing any
  // other way takes it off too -- a moment later, so React's dev double-mount
  // doesn't close the camera it has just opened again.
  useEffect(() => {
    const mark = `${Date.now()}-${Math.random()}`;
    let popped = false;
    window.history.pushState({ ...(window.history.state || {}), romsBillCamera: mark }, '');
    const onPop = () => { popped = true; latest.current.onClose?.(); };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!popped) setTimeout(() => { if (window.history.state?.romsBillCamera === mark) window.history.back(); }, 0);
    };
  }, []);

  // No page scroll behind the camera, Escape closes it on a PC, and the
  // shutter has the focus, so Space or Enter takes the photo.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => { if (e.key === 'Escape') latest.current.onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = before;
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => { if (phase === 'live') shutterRef.current?.focus(); }, [phase]);

  // The preview's object URL goes when the shot does.
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const capture = async () => {
    const video = videoRef.current;
    if (phase !== 'live' || !video?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY); });
    if (!blob) return;
    const file = new File([blob], photoName(), { type: 'image/jpeg' });
    setShot({ file, url: URL.createObjectURL(blob), blurry: looksBlurry(canvas) });
    setZoom(false);
    setPhase('shot');
    video.pause();
  };

  const retake = () => {
    setShot(null);
    setZoom(false);
    if (streamRef.current) {
      setPhase('live');
      videoRef.current?.play().catch(() => {});
    } else {
      setPhase('opening');
      setOpened((o) => ({ ...o, n: o.n + 1 }));
    }
  };

  const keep = (more) => {
    onPhoto(shot.file, { more });
    setAdded((n) => n + 1);
    if (more) retake();
    else onClose();
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torch) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch.on }] });
      setTorch({ on: !torch.on });
    } catch { setTorch(null); }
  };

  const switchCamera = () => {
    if (cameras.length < 2) return;
    const next = cameras[(cameras.indexOf(cameraId) + 1) % cameras.length];
    setTorch(null);
    setPhase('opening');
    setOpened((o) => ({ n: o.n + 1, deviceId: next }));
  };

  const tryAgain = () => {
    setError('');
    setPhase('opening');
    setOpened((o) => ({ ...o, n: o.n + 1 }));
  };

  // The phone's camera app: each photo taken there comes back as a picked file.
  const fromApp = (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    picked.forEach((f, i) => onPhoto(f, { more: i < picked.length - 1 }));
    if (picked.length) onClose();
  };

  const page = added + 1;
  const title = phase === 'shot' ? `Check page ${page}` : `Bill photo · page ${page}`;
  const live = phase === 'live' || phase === 'opening' || phase === 'paused';

  // ------------------------------------------------------------------ layout

  // A phone held sideways only: a PC's window is landscape too.
  const side = (cls) => (full ? cls : '');
  const shell = full
    ? 'fixed inset-0 z-[60] bg-black text-white flex flex-col landscape:flex-row h-[100dvh] overscroll-contain select-none'
    : 'fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4';
  const stage = full ? 'relative flex-1 min-h-0 min-w-0 bg-black' : 'relative h-[60dvh] min-h-64 bg-black';
  const bar = full
    ? 'shrink-0 grid grid-cols-3 items-center gap-2 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] landscape:grid-cols-1 landscape:grid-rows-3 landscape:w-40 landscape:px-3 landscape:py-[max(1rem,env(safe-area-inset-bottom))] landscape:pr-[max(0.75rem,env(safe-area-inset-right))]'
    : 'grid grid-cols-3 items-center gap-2 px-4 py-3 bg-black';

  const topBar = (
    <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 px-2 pb-6 pt-[max(0.5rem,env(safe-area-inset-top))] bg-gradient-to-b from-black/70 to-transparent">
      <button type="button" onClick={onClose} aria-label="Close the camera" className={ROUND}><X size={22} /></button>
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-white">{title}</h2>
      {live && torch && (
        <button type="button" onClick={toggleTorch} aria-label={torch.on ? 'Turn the torch off' : 'Turn the torch on'} aria-pressed={torch.on} className={ROUND}>
          {torch.on ? <FlashlightOff size={20} /> : <Flashlight size={20} />}
        </button>
      )}
      {live && cameras.length > 1 && (
        <button type="button" onClick={switchCamera} aria-label="Switch camera" className={ROUND}><SwitchCamera size={20} /></button>
      )}
    </div>
  );

  const picture = (
    <div className={stage}>
      <video
        ref={videoRef}
        playsInline
        muted
        aria-label="Camera"
        onClick={() => videoRef.current?.play().catch(() => {})}
        className={`w-full h-full object-contain touch-none ${live ? '' : 'hidden'}`}
      />
      {phase === 'shot' && shot && (
        <div className={`absolute inset-0 ${zoom ? 'overflow-auto' : ''}`}>
          <button
            type="button"
            onClick={() => setZoom((z) => !z)}
            aria-label={zoom ? 'Fit the photo to the screen' : 'Zoom in to check the text'}
            className={`block ${zoom ? 'cursor-zoom-out' : 'w-full h-full cursor-zoom-in'}`}
          >
            <img src={shot.url} alt={`Page ${page}`} className={zoom ? 'max-w-none' : 'w-full h-full object-contain'} />
          </button>
        </div>
      )}
      {phase === 'live' && added === 0 && (
        <p className="pointer-events-none absolute inset-x-3 bottom-3 mx-auto w-fit max-w-[calc(100%-1.5rem)] rounded-lg bg-black/60 px-3 py-1.5 text-center text-xs text-white/90">
          Lay the bill flat in good light and fill the frame with it. One photo per page.
        </p>
      )}
      {phase === 'opening' && <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Opening the camera…</p>}
      {phase === 'paused' && <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Starting the camera again…</p>}
      {phase === 'error' && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <TriangleAlert size={30} aria-hidden="true" className="text-amber-400" />
          <p className="max-w-md text-sm text-white/90">{error}</p>
          <div className="flex w-full max-w-xs flex-col gap-2">
            <button type="button" onClick={() => appInputRef.current?.click()} className={`${PILL} bg-white text-[#003049]`}>
              <ImagePlus size={18} /> Use phone&apos;s camera app
            </button>
            {onUploadInstead && (
              <button type="button" onClick={onUploadInstead} className={`${PILL} border border-white/60 text-white`}>
                <Upload size={18} /> Upload a file instead
              </button>
            )}
            <button type="button" onClick={tryAgain} className={`${PILL} text-white/80 hover:text-white`}>Try again</button>
          </div>
        </div>
      )}
      {phase === 'shot' && shot && (
        <p
          role="note"
          className={`pointer-events-none absolute inset-x-3 bottom-3 mx-auto w-fit max-w-[calc(100%-1.5rem)] rounded-lg px-3 py-1.5 text-center text-xs ${shot.blurry ? 'bg-amber-400 text-amber-950' : 'bg-black/60 text-white'}`}
        >
          {zoom ? <ZoomOut size={12} aria-hidden="true" className="inline mr-1" /> : <ZoomIn size={12} aria-hidden="true" className="inline mr-1" />}
          {shot.blurry ? 'This may be blurry — tap to zoom and check, or retake it.' : 'Tap to zoom and check the amounts can be read.'}
        </p>
      )}
      {full && topBar}
    </div>
  );

  const controls = phase === 'error' ? null : phase === 'shot' ? (
    <div className={bar}>
      <button type="button" onClick={retake} className={`${PILL} justify-self-start ${side('landscape:justify-self-stretch')} text-white hover:bg-white/10`}>
        <RotateCcw size={18} /> Retake
      </button>
      <button type="button" onClick={() => keep(true)} className={`${PILL} justify-self-center ${side('landscape:justify-self-stretch')} border border-white/60 text-white hover:bg-white/10`}>
        <Check size={18} /> Next page
      </button>
      <button type="button" onClick={() => keep(false)} className={`${PILL} justify-self-end ${side('landscape:justify-self-stretch')} bg-white text-[#003049] font-semibold`}>
        <Check size={18} /> Use photo
      </button>
    </div>
  ) : (
    <div className={bar}>
      <div className={`justify-self-start ${side('landscape:justify-self-center')}`}>
        {added > 0 ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1.5 text-xs font-medium">
            <Check size={14} aria-hidden="true" /> {added} added
          </span>
        ) : (
          <button type="button" onClick={() => appInputRef.current?.click()} className="text-xs text-white/70 underline hover:text-white">
            Camera app
          </button>
        )}
      </div>
      <button
        ref={shutterRef}
        type="button"
        onClick={capture}
        disabled={phase !== 'live'}
        aria-label="Take the photo"
        className="justify-self-center w-[72px] h-[72px] rounded-full border-4 border-white bg-white/20 p-1 disabled:opacity-40 focus:outline-none focus-visible:ring-4 focus-visible:ring-white/50"
      >
        <span className="block w-full h-full rounded-full bg-white" />
      </button>
      <div className={`justify-self-end ${side('landscape:justify-self-center')}`}>
        {added > 0 && (
          <button type="button" onClick={onClose} className={`${PILL} bg-white text-[#003049] font-semibold`}>
            Done
          </button>
        )}
      </div>
    </div>
  );

  return createPortal(
    <div className={shell}>
      <input ref={appInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={fromApp} />
      {full ? (
        <div role="dialog" aria-modal="true" aria-label="Take a photo of the bill" className="contents">
          {picture}
          {controls}
        </div>
      ) : (
        <div role="dialog" aria-modal="true" aria-label="Take a photo of the bill" className="relative w-full max-w-3xl overflow-hidden rounded-2xl bg-black text-white shadow-2xl">
          {picture}
          {topBar}
          {controls}
        </div>
      )}
    </div>,
    document.body,
  );
}
