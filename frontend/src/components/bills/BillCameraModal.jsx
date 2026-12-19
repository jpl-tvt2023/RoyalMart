import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, Check, ImagePlus } from 'lucide-react';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import { cameraErrorText, photoName } from '../../utils/billFiles';

// The back camera, at the most a phone gives up to 1920 on the long side: a
// bill's small print stays readable, and the photo is shrunk before it is sent.
const VIDEO = { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
const JPEG_QUALITY = 0.92;

/**
 * Take a photo of a bill, in the page. Opens the camera (the back one on a
 * phone), shows it live, and on Capture shows the shot to keep or retake.
 * onPhoto(file) gets each photo kept, as a JPEG File; `more` says whether the
 * person wants to take another page straight after.
 *
 * Where the camera can't open in the page (blocked, none, plain http), the
 * phone's own camera app is offered instead -- an <input capture> needs no
 * permission from the page.
 */
export default function BillCameraModal({ onPhoto, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const appInputRef = useRef(null);
  const [phase, setPhase] = useState('opening'); // opening | live | shot | error
  const [error, setError] = useState('');
  const [shot, setShot] = useState(null); // { file, url }
  const [opened, setOpened] = useState(0); // bumped to open the camera again

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  useEffect(() => {
    let stopped = false;
    (async () => {
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
          throw Object.assign(new Error('no camera'), { name: window.isSecureContext ? 'NotFoundError' : 'SecurityError' });
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: VIDEO });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current;
        video.srcObject = stream;
        try { await video.play(); } catch { /* a tap on the video starts it */ }
        if (!stopped) setPhase('live');
      } catch (err) {
        if (stopped) return;
        stopStream(); // no camera light behind an error message
        setError(cameraErrorText(err));
        setPhase('error');
      }
    })();
    // A hidden tab keeps the camera light on for nothing: close instead.
    const onVisibility = () => { if (document.hidden) onClose(); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVisibility);
      stopStream();
    };
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps

  // The preview's object URL goes when the shot does.
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const capture = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY); });
    if (!blob) return;
    const file = new File([blob], photoName(), { type: 'image/jpeg' });
    setShot({ file, url: URL.createObjectURL(blob) });
    setPhase('shot');
    video.pause();
  };

  const retake = () => {
    setShot(null);
    setPhase('live');
    videoRef.current?.play().catch(() => {});
  };

  const keep = (more) => {
    onPhoto(shot.file, { more });
    if (more) retake();
    else onClose();
  };

  // The phone's camera app: each photo taken there comes back as a picked file.
  const fromApp = (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    picked.forEach((f, i) => onPhoto(f, { more: i < picked.length - 1 }));
    if (picked.length) onClose();
  };

  return (
    <Modal isOpen onClose={onClose} title="Take a photo of the bill" size="lg">
      <input ref={appInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={fromApp} />

      {phase === 'error' ? (
        <div className="space-y-4">
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">{error}</div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => appInputRef.current?.click()}>
              <ImagePlus size={16} /> Use camera app
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setError(''); setPhase('opening'); setOpened((n) => n + 1); }}>
              Try again
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3] flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              onClick={() => videoRef.current?.play().catch(() => {})}
              className={`w-full h-full object-contain ${phase === 'shot' ? 'hidden' : ''}`}
            />
            {phase === 'shot' && shot && <img src={shot.url} alt="The photo just taken" className="w-full h-full object-contain" />}
            {phase === 'opening' && <span className="absolute text-sm text-white/80">Opening the camera…</span>}
          </div>
          <p className="text-xs text-gray-500">
            Lay the bill flat in good light and fill the frame with it. A bill of several pages is one photo per page.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => appInputRef.current?.click()} className="text-xs text-gray-500 hover:text-[#003049] underline">
              Use the camera app instead
            </button>
            {phase === 'shot' ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" onClick={retake}><RotateCcw size={16} /> Retake</Button>
                <Button type="button" variant="outline" onClick={() => keep(true)}><Check size={16} /> Use &amp; take next page</Button>
                <Button type="button" onClick={() => keep(false)}><Check size={16} /> Use photo</Button>
              </div>
            ) : (
              <Button type="button" onClick={capture} disabled={phase !== 'live'}><Camera size={16} /> Capture</Button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
