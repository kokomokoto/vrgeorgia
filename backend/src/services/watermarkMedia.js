/**
 * Overlay "vhome.ge" text watermark (south-west) via sharp — used for R2 display/download.
 */
import sharp from 'sharp';

// libvips keeps decoded images in an operation cache that a shared API instance
// never gets back; one worker thread per image matches the single-CPU instance.
sharp.cache(false);
sharp.concurrency(1);

/** Display variants never need more than this on the long side (gallery + lightbox). */
export const WATERMARK_DISPLAY_MAX_DIMENSION = 1920;

/**
 * Output size after EXIF rotation and optional downscale.
 * @param {{ width?: number, height?: number, orientation?: number }} meta
 * @param {number} [maxDimension]
 */
export function watermarkOutputSize(meta, maxDimension) {
  let width = meta.width || 1600;
  let height = meta.height || 1200;
  if ((meta.orientation || 1) >= 5) [width, height] = [height, width];
  const longSide = Math.max(width, height);
  if (maxDimension && longSide > maxDimension) {
    const scale = maxDimension / longSide;
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      resized: true,
    };
  }
  return { width, height, resized: false };
}

/**
 * @param {Buffer} input
 * @param {{ label?: string, maxDimension?: number, format?: 'webp' | 'jpeg' }} [opts]
 * @returns {Promise<Buffer>}
 */
export async function applyTextWatermark(input, opts = {}) {
  const label = opts.label || 'vhome.ge';
  const format = opts.format === 'jpeg' ? 'jpeg' : 'webp';
  const meta = await sharp(input, { failOn: 'none' }).metadata();
  const { width, height, resized } = watermarkOutputSize(meta, opts.maxDimension);
  const fontSize = Math.max(22, Math.round(Math.min(width, height) * 0.035));
  const padX = Math.round(fontSize * 0.55);
  const padY = Math.round(fontSize * 0.45);
  const safe = String(label).replace(/[<>&"]/g, '');
  // Stroke keeps the mark readable on pale floors / bright skies.
  const strokeW = Math.max(2, Math.round(fontSize * 0.08));
  const svg = `
    <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <text
        x="${padX}"
        y="${height - padY}"
        font-family="Arial, Helvetica, sans-serif"
        font-size="${fontSize}"
        font-weight="700"
        fill="rgba(255,255,255,0.62)"
        stroke="rgba(0,0,0,0.38)"
        stroke-width="${strokeW}"
        paint-order="stroke"
      >${safe}</text>
    </svg>
  `;
  let pipeline = sharp(input, { failOn: 'none' }).rotate();
  if (resized) pipeline = pipeline.resize(width, height, { fit: 'fill' });
  pipeline = pipeline.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]);
  if (format === 'jpeg') {
    return pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  }
  return pipeline.webp({ quality: 80, effort: 4 }).toBuffer();
}
