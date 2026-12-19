import { useRef, useState } from 'react';
import { Camera, Upload } from 'lucide-react';
import Button from '../ui/Button';
import BillCameraModal from './BillCameraModal';
import { ACCEPT } from '../../utils/billFiles';

/**
 * The two ways to add a bill: Take photo (the camera, in the page) and Upload
 * file (PDFs and photos). onFiles(files) gets the Files picked or taken --
 * each photo as it is kept, so a several-page bill arrives a page at a time.
 */
export default function BillAddButtons({ onFiles, disabled = false, size = 'md' }) {
  const pickRef = useRef(null);
  const [camera, setCamera] = useState(false);

  const pick = (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    if (picked.length) onFiles(picked);
  };

  return (
    <>
      <input ref={pickRef} type="file" accept={ACCEPT} multiple className="hidden" onChange={pick} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size={size} variant="secondary" onClick={() => setCamera(true)} disabled={disabled}>
          <Camera size={16} /> Take photo
        </Button>
        <Button type="button" size={size} variant="outline" onClick={() => pickRef.current?.click()} disabled={disabled}>
          <Upload size={16} /> Upload file
        </Button>
      </div>
      {camera && <BillCameraModal onPhoto={(file) => onFiles([file])} onClose={() => setCamera(false)} />}
    </>
  );
}
