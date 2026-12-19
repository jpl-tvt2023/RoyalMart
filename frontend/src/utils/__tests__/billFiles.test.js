import { describe, expect, test } from 'vitest';
import { kindOf, refusal, fitWithin, sizeText, photoName, cameraErrorText } from '../billFiles';

describe('bill files', () => {
  test('kindOf reads the name or the type, and knows HEIC', () => {
    expect(kindOf('bill.PDF')).toBe('pdf');
    expect(kindOf('blob', 'application/pdf')).toBe('pdf');
    expect(kindOf('photo.jpeg')).toBe('image');
    expect(kindOf('x', 'image/webp')).toBe('image');
    expect(kindOf('IMG_1.HEIC')).toBe('heic');
    expect(kindOf('mail.eml')).toBeNull();
    expect(kindOf('sheet.xlsx')).toBeNull();
  });

  test('refusal says what to do, or nothing', () => {
    expect(refusal({ name: 'a.pdf', type: '', size: 10 })).toBeNull();
    expect(refusal({ name: 'a.pdf', type: '', size: 0 })).toMatch(/empty/);
    expect(refusal({ name: 'a.docx', type: '', size: 10 })).toMatch(/PDFs and photos/);
    expect(refusal({ name: 'a.heic', type: '', size: 10 })).toMatch(/HEIC/);
  });

  test('fitWithin never scales up and keeps the shape', () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600, scale: 1 });
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500, scale: 0.5 });
  });

  test('sizeText and photoName', () => {
    expect(sizeText(512)).toBe('512 B');
    expect(sizeText(250 * 1024)).toBe('250 KB');
    expect(sizeText(3.2 * 1048576)).toBe('3.2 MB');
    expect(photoName(new Date(2026, 11, 19, 10, 5, 9))).toBe('bill-20261219-100509.jpg');
  });

  test('cameraErrorText points to the camera app when the page camera is blocked', () => {
    expect(cameraErrorText({ name: 'NotAllowedError' }, { secure: true, ios: false })).toMatch(/camera app/);
    expect(cameraErrorText({ name: 'NotAllowedError' }, { secure: true, ios: true })).toMatch(/iPhone/);
    expect(cameraErrorText({ name: 'NotFoundError' }, { secure: true })).toMatch(/No camera/);
    expect(cameraErrorText({}, { secure: false })).toMatch(/https/);
  });
});
