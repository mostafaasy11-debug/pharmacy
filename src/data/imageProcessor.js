// @ts-check

export const MAX_IMAGE_DIM = 400;
const IMAGE_QUALITY = 0.75;

/**
 * Detect an image MIME type from magic bytes (the file name can lie, Blobs from ZIPs have no type).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function sniffImageMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
  if (bytes.length >= 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  return 'application/octet-stream';
}

/**
 * Compute target size keeping aspect ratio, never upscaling.
 * @param {number} w
 * @param {number} h
 * @param {number} max
 * @returns {{ width: number, height: number }}
 */
export function fitWithin(w, h, max) {
  if (w <= 0 || h <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * @param {any} canvas
 * @param {string} mime
 * @param {number} quality
 * @returns {Promise<Blob | null>}
 */
function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    try {
      if ('convertToBlob' in canvas) {
        canvas.convertToBlob({ type: mime, quality }).then(resolve, () => resolve(null));
      } else {
        canvas.toBlob((b) => resolve(b || null), mime, quality);
      }
    } catch {
      resolve(null);
    }
  });
}

async function encode(bitmap, max = MAX_IMAGE_DIM) {
  const { width, height } = fitWithin(bitmap.width, bitmap.height, max);
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = /** @type {any} */ (canvas.getContext('2d'));
  ctx.fillStyle = '#ffffff'; // Flatten transparent PNGs onto clean white background
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);

  let blob = await canvasToBlob(canvas, 'image/webp', IMAGE_QUALITY);
  if (!blob || blob.size === 0 || blob.type !== 'image/webp') {
    blob = await canvasToBlob(canvas, 'image/jpeg', IMAGE_QUALITY);
  }
  if (!blob || blob.size === 0) throw new Error('ENCODE_FAILED');
  return { blob, width, height };
}

/**
 * Downscale and compress an image to at most 400x400 WebP (0.75 quality, JPEG fallback).
 * Falls back to untouched bytes if Canvas/ImageBitmap decoding is unavailable.
 * @param {Uint8Array} bytes
 * @returns {Promise<{ displayBlob: Blob, thumbBlob: Blob | null, width: number, height: number }>}
 */
export async function processImage(bytes) {
  const mime = sniffImageMime(bytes);
  const original = new Blob([bytes], { type: mime });
  if (typeof createImageBitmap !== 'function') {
    return { displayBlob: original, thumbBlob: null, width: 0, height: 0 };
  }
  try {
    const bitmap = await createImageBitmap(original);
    try {
      const display = await encode(bitmap, MAX_IMAGE_DIM);
      const keepOriginal =
        bitmap.width <= MAX_IMAGE_DIM &&
        bitmap.height <= MAX_IMAGE_DIM &&
        (mime === 'image/webp' || mime === 'image/jpeg') &&
        original.size <= display.blob.size;
      const displayBlob = keepOriginal ? original : display.blob;
      return { displayBlob, thumbBlob: null, width: display.width, height: display.height };
    } finally {
      bitmap.close?.();
    }
  } catch {
    return { displayBlob: original, thumbBlob: null, width: 0, height: 0 };
  }
}
