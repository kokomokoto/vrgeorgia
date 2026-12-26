# Regression history

Short log of issues that already bit us. Newest first.

## 2026-12 — New uploads left gallery wm/v3 copies missing (REG-020)

- **Seen:** After publishing a listing, gallery `wm/v3` URLs returned 404 until someone opened the page and the API fallback created the copy
- **Cause:** Upload stored the master and queued only `derived/v1` card thumbs. Public detail responses already pointed at `wm/v3`, so the first visitor hit a missing object
- **Fix / Guard:** After upload, queue `getOrCreateDisplayVariant` for each regular photo on the same serial chain as derived thumbs. Keep the gallery fallback if a copy is still missing

## 2026-12 — Favorites and compare ignored the selected site language (REG-019)

- **Seen:** With KA selected, `/favorites` showed English titles and `Tbilisi` while the homepage showed the same listings in Georgian
- **Cause:** Favorites and compare called `getProperty(id)` without `lang`. The API then used the browser `Accept-Language`, which was English
- **Fix / Guard:** Pass `apiLang(i18n.language)` into those detail requests and reload when the language changes. Do not depend on `Accept-Language` for listing text

## 2026-12 — Listing gallery photos disappeared behind cached wm/v3 404s (REG-018)

- **Seen:** Listing galleries showed broken photo placeholders while homepage cards still loaded. `GET` of a missing `https://media.vhome.ge/vrgeorgia/wm/v3/...webp` returned a cached 404 with `max-age=14400`
- **Cause:** Many listings had no `wm/v3` copy. Cloudflare kept the 404 for 4 hours. The page fallback reused the same wm URL because public APIs no longer return the master URL
- **Fix / Guard:** Create missing `wm/v3` copies, purge that prefix, check existence in R2, and fall back to `/api/media/watermarked`. Browser Cache TTL stays on Respect Existing Headers

## 2026-12 — Original listing photos were publicly downloadable (REG-017)

- **Seen:** A site review found master photo URLs such as `https://media.vhome.ge/vrgeorgia/properties/...` open without a watermark. The same files were also reachable on the bucket `r2.dev` URL
- **Cause:** Public property APIs returned the R2 master URLs, and the bucket custom domain plus public development URL served those objects to anyone
- **Fix / Guard:** Public responses rewrite listing photos to watermarked or derived copies. Masters are read with R2 credentials only. Panoramas stream through `/api/media/panorama`. Close public GET of `vrgeorgia/properties/` and disable the `r2.dev` URL

## 2026-12 — Language cookie redirected to localhost after Hetzner move (REG-016)

- **Seen:** After the frontend moved to Hetzner, a visitor with `vh_lang=en` who opened `https://vhome.ge/` was redirected to `https://localhost:3000/en`
- **Cause:** Middleware built the redirect from `request.nextUrl`, and the standalone Node server's URL is the local listen address behind nginx
- **Fix / Guard:** Build public redirects from `Host` / `X-Forwarded-Host` and `X-Forwarded-Proto`. Do not use `request.nextUrl` for absolute redirect URLs on the self-hosted frontend

## 2026-12 — Watermark became boxes after API host move (REG-015)

- **Seen:** After the API moved to a minimal Ubuntu host, newly generated gallery watermarks showed empty boxes instead of `vhome.ge`. Older copies created on Render stayed readable.
- **Cause:** `applyTextWatermark` drew SVG `<text>` with `Arial, Helvetica, sans-serif`. The new host had no fontconfig and no Latin fonts, so librsvg painted missing-glyph boxes and those copies were stored on R2.
- **Fix / Guard:** Bundle Liberation Sans Bold and rasterize the label with sharp `fontfile`. Display copies moved to `wm/v3`. Do not rely on system fonts for watermarks.

## 2026-12 — Tour drafts were readable and deletable without login (REG-014)

- **Seen:** Production audit found `GET /api/tours` returned every tour, `GET /api/tours/{id}` returned a live draft, and `DELETE /api/tours/{id}` moved a tour to trash with no session
- **Cause:** Tour API used optional auth only, and the editor was allowed to work without a token
- **Fix / Guard:** Draft list/read/write require login and tour access; published viewer stays public; editor waits for the parent login token before calling draft APIs

## 2026-12 — Photo publish dropped the API connection (REG-013)

- **Seen:** Agent publish on vhome.ge saved the listing (example #100668) then showed „სერვერთან კავშირი ვერ მოხერხდა“; the public card had no photos until a later retry. Same report again after that.
- **Cause:** API RSS stays about 1.3 GB idle. A photo batch decoded with sharp (plus WebP/watermark work) while Render's proxy was waiting with no bytes, so the browser lost the response. Short retries finished before a restart came back.
- **Fix / Guard:** One photo per request, release the multer buffer before sharp, queue WebP variants after the request, one sharp job at a time, retries spanning about two minutes on the same listing



## 2026-12 — Lightbox open stayed undersized (REG-012)

- **Seen:** Opening a property gallery photo left it small in the center; zooming made it reach height/width bounds
- **Cause:** `max-width`/`max-height` + `object-contain` only shrink — they never upscale below the stage
- **Fix / Guard:** `LightboxZoomImage` computes `fitSize` (contain upscale/downscale) on load/resize; avoid nulling fit on src change

## 2026-12 — Daily OOM on Render with low traffic (REG-011)

- **Seen:** `vrgeorgia-frontend exceeded its memory limit` several times a day; idle memory ~90% of 512 MB
- **Cause:** Every map visit downloaded the full 5000-item list twice (main + price/area range) uncached; property pages ran sharp watermarking per photo per visitor; `/api/media/raw` buffered whole panoramas; Next in-memory ISR cache on a 512 MB instance
- **Fix / Guard:** 30 s single-flight public micro-cache with write invalidation; `view=map` slim payload; range list reused when no price/area filter; watermark copies stored once in R2 and redirected; streamed raw media; `cacheMaxMemorySize: 0` off Vercel

## 2026-12 — Vercel frontend blocked 3D tour iframe (REG-010)

- **Seen:** `vhome-mocha.vercel.app` listing 3D Tour stayed blank; API `/v/{id}` opened directly
- **Cause:** Tour CSP `frame-ancestors` listed vhome.ge / Render frontend, not Vercel hosts
- **Fix / Guard:** Allow Vercel hosts in tour-builder CSP; rebuild tour UI so Next headers update

## 2026-11 — Edit draft auto-saved photo deletes (REG-004)

- **Seen:** Edit delete photos without Save; reopen (even other PC) still showed deletes; public page unchanged
- **Cause:** `updateProperty(..., { draft: true })` on every photo delete/reorder; `for-edit` overlaid `editDraft`
- **Fix:** Local-only photo mutations until Save; discard draft on edit page load; staged uploads discarded if unsaved

## 2026-12 — Homepage WebP derived variants (R2)

- **Seen:** Home/cards loaded full master JPEGs from R2 (Cloudinary-style thumbs gone after cutover)
- **Cause:** CF Image Resizing left off (quota/429 risk); no stored display sizes
- **Fix:** Upload + lazy `/api/media/variant` writes `vrgeorgia/derived/v1/w400|w800|w1600/*.webp`; frontend prefers those URLs with master fallback

## 2026-12 — Watermark gallery direct R2 (REG-011)

- **Seen:** Every property photo still hit Render `/api/media/watermarked` (302 hop) → Hobby bandwidth
- **Cause:** Frontend always used API URL even though `wm/v1` copies already lived on R2
- **Fix:** Frontend builds the same content-addressed `media.vhome.ge/vrgeorgia/wm/v1/{sha1}.jpg` URL; API only on miss/download

## 2026-12 — Watermark display WebP (REG-011)
- **Seen:** Gallery watermark copies were JPEG (`wm/v1/*.jpg`) — larger than needed for on-screen display
- **Fix:** Display variants moved to `wm/v2/{sha1}.webp`; download=`1` stays JPEG for save-as

## 2026-12 — R2 CORS on media.vhome.ge (REG-003)

- **Seen:** `/api/media/raw` proxied every 360° through Render → Hobby bandwidth burn
- **Cause:** Bucket had no CORS; resolvers forced proxy for `media.vhome.ge`
- **Fix:** R2 CORS Policy (GET/HEAD for vhome/vrgeorgia/tour/local origins); frontend + tour-builder prefer direct R2 URLs, proxy as fallback

## 2026-11 — Tour / panorama CORS on R2 (REG-003)

- **Seen:** Panorama cannot be loaded after Cloudinary → R2
- **Cause:** `media.vhome.ge` without CORS for WebGL/PSV
- **Fix:** Proxy via `/api/media/raw` in tour-builder + frontend panorama URL resolution (superseded 2026-12 by bucket CORS + direct URLs)

## 2026-11 — Copy link only for link-only modes (REG-005)

- **Seen:** One admin saw copy, another did not on "same" live data
- **Cause:** UI required unlisted/sold_unlisted + shareToken; `/profile` is also per-owner
- **Fix:** Show copy for all visibility modes; append `?t=` only when needed

## 2026-11 — Sold eye icon resized button (REG-006)

- **Seen:** Sold control grew after selection because eye appeared only when active
- **Fix:** Always show eye on sold control

## 2026-11 — Cloudinary cutover / R2 media (REG-001, REG-002)

- **Seen:** Transform quota / billing risk; uploads and galleries must stay on R2
- **Guard:** Keep `MEDIA_PROVIDER=r2` and public base `media.vhome.ge`
