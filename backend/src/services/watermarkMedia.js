/**
 * Overlay "vhome.ge" text watermark (south-west) via sharp — used for R2 display/download.
 *
 * Text is rasterized with a bundled Liberation Sans file. SVG <text> depends on
 * fontconfig + system fonts; a minimal Ubuntu host has neither, and librsvg then
 * draws missing-glyph boxes instead of the label.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

// libvips keeps decoded images in an operation cache that a shared API instance
// never gets back; one worker thread per image matches the single-CPU instance.
sharp.cache(false);
sharp.concurrency(1);

/** Display variants never need more than this on the long side (gallery + lightbox). */
export const WATERMARK_DISPLAY_MAX_DIMENSION = 1920;

const FONT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../assets/fonts/LiberationSans-Bold.ttf'
);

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

/** @param {string} value */
function escapePango(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Rasterize the label with the bundled font so rendering does not need OS fonts.
 * @param {string} label
 * @param {number} fontSize
 * @param {string} color
 * @param {number} alphaPercent
 * @returns {Promise<Buffer>}
 */
async function renderLabelPng(label, fontSize, color, alphaPercent) {
  if (!fs.existsSync(FONT_PATH)) {
    const err = new Error(`Watermark font missing: ${FONT_PATH}`);
    err.code = 'WATERMARK_FONT_MISSING';
    throw err;
  }
  const markup = `<span foreground="${color}" alpha="${alphaPercent}%">${escapePango(label)}</span>`;
  return sharp({
    text: {
      text: markup,
      font: `Liberation Sans Bold ${fontSize}`,
      fontfile: FONT_PATH,
      rgba: true,
      dpi: 72,
    },
  })
    .png()
    .toBuffer();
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
  const fill = await renderLabelPng(safe, fontSize, '#FFFFFF', 62);
  const stroke = await renderLabelPng(safe, fontSize, '#000000', 38);
  const textMeta = await sharp(fill).metadata();
  const textW = textMeta.width || 1;
  const textH = textMeta.height || fontSize;
  const left = Math.min(padX, Math.max(0, width - textW));
  const top = Math.max(0, height - padY - textH);

  /** @type {Array<{ input: Buffer, top: number, left: number }>} */
  const composites = [];
  for (let dy = -strokeW; dy <= strokeW; dy += 1) {
    for (let dx = -strokeW; dx <= strokeW; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      if (dx * dx + dy * dy > strokeW * strokeW) continue;
      const strokeTop = top + dy;
      const strokeLeft = left + dx;
      if (strokeTop < 0 || strokeLeft < 0) continue;
      if (strokeTop + textH > height || strokeLeft + textW > width) continue;
      composites.push({ input: stroke, top: strokeTop, left: strokeLeft });
    }
  }
  composites.push({ input: fill, top, left });

  let pipeline = sharp(input, { failOn: 'none' }).rotate();
  if (resized) pipeline = pipeline.resize(width, height, { fit: 'fill' });
  pipeline = pipeline.composite(composites);
  if (format === 'jpeg') {
    return pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  }
  return pipeline.webp({ quality: 80, effort: 4 }).toBuffer();
}
