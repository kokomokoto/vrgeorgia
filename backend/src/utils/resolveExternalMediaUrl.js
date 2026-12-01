/**
 * External media URL normalize — Tenor/Giphy page -> direct CDN URL.
 * tenor.com/...gif is often an HTML page, not a GIF file.
 */

const FETCH_TIMEOUT_MS = 12_000;
const cache = new Map();

function rewriteTenorMediaHost(url) {
  const m = String(url || '').match(
    /^https?:\/\/media1\.tenor\.com\/m\/([^/?#]+)\/([^?#]+)(\?[^#]*)?(#.*)?$/i
  );
  if (m) return `https://media.tenor.com/${m[1]}/${m[2]}${m[3] || ''}${m[4] || ''}`;
  return String(url || '').trim();
}

export function needsExternalMediaResolve(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'tenor.com') return true;
    if (host === 'giphy.com') return /\/gifs\//i.test(u.pathname) || /\/media\//i.test(u.pathname);
    if (host === 'media.giphy.com' || host === 'i.giphy.com') return false;
    if (host === 'media.tenor.com' || host === 'c.tenor.com') return false;
    if (host === 'media1.tenor.com') return true;
    return false;
  } catch {
    return false;
  }
}

function extractMetaContent(html, attrName, attrValue) {
  const re = new RegExp(
    `<meta[^>]+${attrName}=["']${attrValue}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrValue}["']`,
    'i'
  );
  return html.match(re)?.[1] || html.match(re2)?.[1] || null;
}

function pickDirectFromHtml(html) {
  const candidates = [
    extractMetaContent(html, 'property', 'og:image'),
    extractMetaContent(html, 'name', 'twitter:image'),
    extractMetaContent(html, 'itemprop', 'contentUrl'),
    extractMetaContent(html, 'property', 'og:video'),
    extractMetaContent(html, 'property', 'og:video:url'),
  ].filter(Boolean);

  for (const c of candidates) {
    const rewritten = rewriteTenorMediaHost(c);
    if (/^https?:\/\//i.test(rewritten)) return rewritten;
  }

  const mediaMatch = html.match(
    /https?:\/\/(?:media|c)\.tenor\.com\/[A-Za-z0-9_-]+\/[^\s"'<>]+/i
  );
  if (mediaMatch?.[0]) return rewriteTenorMediaHost(mediaMatch[0].replace(/&amp;/g, '&'));

  const media1 = html.match(
    /https?:\/\/media1\.tenor\.com\/m\/[A-Za-z0-9_-]+\/[^\s"'<>]+/i
  );
  if (media1?.[0]) return rewriteTenorMediaHost(media1[0].replace(/&amp;/g, '&'));

  return null;
}

function resolveGiphyPage(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host !== 'giphy.com') return null;
    const m = u.pathname.match(/\/gifs\/(?:[^/]+-)?([a-zA-Z0-9]+)/i);
    if (m?.[1]) return `https://i.giphy.com/${m[1]}.gif`;
    const media = u.pathname.match(/\/media\/([a-zA-Z0-9]+)/i);
    if (media?.[1]) return `https://i.giphy.com/${media[1]}.gif`;
    return null;
  } catch {
    return null;
  }
}

function detectKind(url) {
  const s = String(url || '');
  if (/\.(mp4|webm|ogg|mov)(\?|#|$)/i.test(s)) return 'video';
  if (/\.gif(\?|#|$)/i.test(s) || /giphy\.com|tenor\.com/i.test(s)) return 'gif';
  return 'image';
}

export async function resolveExternalMediaUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    const err = new Error('URL is empty');
    err.status = 400;
    throw err;
  }

  let url = input;
  if (!/^https?:\/\//i.test(url) && !url.startsWith('data:')) {
    url = `https://${url}`;
  }

  try {
    // eslint-disable-next-line no-new
    new URL(url);
  } catch {
    const err = new Error('Invalid URL');
    err.status = 400;
    throw err;
  }

  url = rewriteTenorMediaHost(url);

  if (!needsExternalMediaResolve(url)) {
    return { url, kind: detectKind(url), resolved: false };
  }

  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
    return { ...cached.value, resolved: true };
  }

  const giphy = resolveGiphyPage(url);
  if (giphy) {
    const value = { url: giphy, kind: 'gif', resolved: true };
    cache.set(url, { at: Date.now(), value });
    return value;
  }

  if (/^https?:\/\/media1\.tenor\.com\//i.test(url) && !/\/m\//i.test(url)) {
    return { url, kind: detectKind(url), resolved: false };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; VhomeMediaResolver/1.0; +https://vhome.ge)',
        Accept: 'text/html,application/xhtml+xml,image/*,*/*;q=0.8',
      },
    });
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.startsWith('image/') || contentType.startsWith('video/')) {
      const finalUrl = rewriteTenorMediaHost(res.url || url);
      const value = { url: finalUrl, kind: detectKind(finalUrl), resolved: finalUrl !== input };
      cache.set(url, { at: Date.now(), value });
      return value;
    }
    const html = await res.text();
    const direct = pickDirectFromHtml(html);
    if (!direct) {
      const err = new Error(
        'This link is a page, not direct media. Paste a direct GIF/video URL (e.g. media.tenor.com or i.giphy.com)'
      );
      err.status = 422;
      throw err;
    }
    const value = { url: rewriteTenorMediaHost(direct), kind: detectKind(direct), resolved: true };
    cache.set(url, { at: Date.now(), value });
    return value;
  } catch (e) {
    if (e?.status) throw e;
    const err = new Error(
      e?.name === 'AbortError'
        ? 'Media link resolve timed out'
        : e?.message || 'Media link resolve failed'
    );
    err.status = 502;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}