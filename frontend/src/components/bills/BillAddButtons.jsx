import { useRef, useState } from 'react';
import { Camera, Upload } from 'lucide-react';
import Button from '../ui/Button';
import BillCameraModal from './BillCameraModal';
import { ACCEPT } from '../../utils/billFiles';

/**
 * The choice of how to add a bill, the same on a phone and a PC (client,
 * 2026-12-20): Take photo (the camera, full screen on a phone) and Upload file
 * (PDFs and photos). On a phone they are two big buttons side by side.
 * onFiles(files) gets the Files picked or taken -- each photo as it is kept,
 * so a several-page bill arrives a page at a time.
 */
export default function BillAddButtons({ onFiles, disabled = false, size = 'md' }) {
  const pickRef = useRef(null);
  const [camera, setCamera] = useState(false);

  const pick = (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    if (picked.length) onFiles(picked);
  };
  const upload = () => pickRef.current?.click();
  const big = 'max-sm:h-12 max-sm:justify-center pointer-coarse:h-12 pointer-coarse:justify-center';

  return (
    <>
      <input ref={pickRef} type="file" accept={ACCEPT} multiple className="hidden" onChange={pick} />
      <div className="flex flex-wrap gap-2 max-sm:grid max-sm:grid-cols-2 pointer-coarse:grid pointer-coarse:grid-cols-2">
        <Button type="button" size={size} variant="secondary" onClick={() => setCamera(true)} disabled={disabled} className={big}>
          <Camera size={16} /> Take photo
        </Button>
        <Button type="button" size={size} variant="outline" onClick={upload} disabled={disabled} className={big}>
          <Upload size={16} /> Upload file
        </Button>
      </div>
      {camera && (
        <BillCameraModal
          onPhoto={(file) => onFiles([file])}
          onUploadInstead={() => { setCamera(false); upload(); }}
          onClose={() => setCamera(false)}
        />
      )}
    </>
  );
}
