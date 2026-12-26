/**
 * Cloudflare R2 storage (S3-compatible).
 * Used when MEDIA_PROVIDER=r2. Transforms happen on Cloudflare Image Resizing
 * at the edge — not here.
 */
import { randomUUID } from 'crypto';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';

function required(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env ${name} for R2 media`);
  return v;
}

export function isR2Configured() {
  return Boolean(
    process.env.CF_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET?.trim() &&
      process.env.R2_PUBLIC_BASE_URL?.trim()
  );
}

let client;

function getClient() {
  if (client) return client;
  const accountId = required('CF_ACCOUNT_ID');
  client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: required('R2_ACCESS_KEY_ID'),
      secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
    },
  });
  return client;
}

function publicBase() {
  return required('R2_PUBLIC_BASE_URL').replace(/\/$/, '');
}

export function keyFromPublicUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const base = process.env.R2_PUBLIC_BASE_URL?.trim().replace(/\/$/, '');
    if (base && url.startsWith(base + '/')) {
      return decodeURIComponent(url.slice(base.length + 1).split('?')[0]);
    }
    if (parsed.hostname.endsWith('.r2.dev')) {
      return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    }
  } catch {
    return null;
  }
  return null;
}

/** True when the object exists in the bucket. Public HEAD on media.vhome.ge returns 403. */
export async function r2ObjectExists(key) {
  if (!key || !isR2Configured()) return false;
  try {
    await getClient().send(
      new HeadObjectCommand({
        Bucket: required('R2_BUCKET'),
        Key: key,
      })
    );
    return true;
  } catch (err) {
    const status = err?.$metadata?.httpStatusCode;
    if (status === 404 || err?.name === 'NotFound' || err?.name === 'NoSuchKey') return false;
    throw err;
  }
}

/** Listing masters live under vrgeorgia/properties/ and must not be fetched anonymously. */
export function isPropertyOriginalUrl(url) {
  const key = keyFromPublicUrl(url);
  return Boolean(key && key.startsWith('vrgeorgia/properties/'));
}

async function bodyToBuffer(body) {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/**
 * Read an object with bucket credentials. Works after the public URL is closed.
 * @param {string} imageUrl
 * @returns {Promise<{ buffer: Buffer, contentType: string, contentLength: number } | null>}
 */
export async function getR2ObjectByUrl(imageUrl) {
  const key = keyFromPublicUrl(imageUrl);
  if (!key || !isR2Configured()) return null;
  const out = await getClient().send(
    new GetObjectCommand({
      Bucket: required('R2_BUCKET'),
      Key: key,
    })
  );
  const buffer = await bodyToBuffer(out.Body);
  return {
    buffer,
    contentType: out.ContentType || 'application/octet-stream',
    contentLength: Number(out.ContentLength) || buffer.length,
  };
}

/**
 * Stream an object with bucket credentials.
 * @param {string} imageUrl
 * @returns {Promise<{ body: import('stream').Readable, contentType: string, contentLength?: number } | null>}
 */
export async function getR2ObjectStreamByUrl(imageUrl) {
  const key = keyFromPublicUrl(imageUrl);
  if (!key || !isR2Configured()) return null;
  const out = await getClient().send(
    new GetObjectCommand({
      Bucket: required('R2_BUCKET'),
      Key: key,
    })
  );
  if (!out.Body) return null;
  return {
    body: out.Body,
    contentType: out.ContentType || 'application/octet-stream',
    contentLength: out.ContentLength,
  };
}

/**
 * @param {Buffer} buffer
 * @param {{ folder?: string, contentType?: string, ext?: string, key?: string, cacheControl?: string }} [opts]
 * @returns {Promise<string>} public HTTPS URL
 */
export async function uploadBufferToR2(buffer, opts = {}) {
  const folder = (opts.folder || 'vrgeorgia/properties').replace(/^\/+|\/+$/g, '');
  const ext = (opts.ext || 'jpg').replace(/^\./, '');
  const key = (opts.key || `${folder}/${randomUUID()}.${ext}`).replace(/^\/+/, '');
  await getClient().send(
    new PutObjectCommand({
      Bucket: required('R2_BUCKET'),
      Key: key,
      Body: buffer,
      ContentType: opts.contentType || 'image/jpeg',
      CacheControl:
        opts.cacheControl ||
        (opts.key ? 'public, max-age=86400' : 'public, max-age=31536000, immutable'),
    })
  );
  return `${publicBase()}/${key}`;
}

/** @returns {Promise<boolean>} */
export async function deleteR2ObjectByUrl(imageUrl) {
  const key = keyFromPublicUrl(imageUrl);
  if (!key) return false;
  try {
    await getClient().send(
      new DeleteObjectCommand({
        Bucket: required('R2_BUCKET'),
        Key: key,
      })
    );
    return true;
  } catch (err) {
    console.error('R2 delete error:', err.message);
    return false;
  }
}
