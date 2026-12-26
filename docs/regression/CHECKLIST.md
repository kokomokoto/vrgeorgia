# Regression checklist (active)

Verify these in runtime before deploy / before saying the site is healthy.  
Default base: local `http://localhost:3000` + API `http://localhost:5000`.  
For production spot-checks use `https://vhome.ge` when the user asks for online.

Agent report values: `pass` | `fail` | `skipped`.

---

## REG-000 — Backend reachability

- **Symptom:** Frontend cannot load data / connection error toast
- **Verify:** `GET http://localhost:5000/api/health` returns OK
- **Pass:** Backend is up before any other item is judged as a code bug
- **Guard:** Start API if down (`npm run dev:api` or `cd backend && npm run dev`)

---

## REG-001 — Property photo upload (R2)

- **Symptom:** Upload fails, photos missing, or Cloudinary used again
- **Verify:** Upload at least one photo on `/upload` or property edit; URL under `media.vhome.ge` (or configured R2 public base), not Cloudinary
- **Pass:** Photo saves and appears in UI; storage path is R2
- **Guard:** Keep `MEDIA_PROVIDER=r2`; do not reintroduce Cloudinary runtime uploads

---

## REG-002 — Gallery / property photos load

- **Symptom:** Broken images on property detail, favorites, compare, or profile cards
- **Verify:** Open a property with photos (`/property/...`). Every gallery photo and every thumb must load, not only the main image. Repeat on `/favorites` and `/compare` when those lists have saved listings
- **Pass:** Every listing photo on the checked pages is visible; no broken-image placeholders
- **Guard:** Prefer R2 / CF image URLs; watch transform quota failures. A missing `wm/v3` copy must still show through the watermark fallback (REG-018)

---

## REG-003 — 360 / virtual tour panorama loads

- **Symptom:** Panorama cannot be loaded / tour blank
- **Verify:** Open a property (or tour-builder scene) with panorama; PSV/tour loads the image
- **Pass:** Panorama texture loads (no CORS/WebGL load error)
- **Guard:** Listing panoramas load through `/api/media/panorama` because master files under `vrgeorgia/properties/` are closed. Tour scenes may still use their own public tour URLs. Do not reopen `/api/media/raw` for listing masters

---

## REG-004 — Edit photos do not persist without Save

- **Symptom:** Delete/reorder photos in edit, leave without Save; reopen edit and changes already applied while public page still old
- **Verify:** On `/property/:id/edit` delete a photo, refresh without Save; edit must show original live photos again. Public page unchanged until Save.
- **Pass:** Unsaved photo edits discarded on reload; Save publishes; Cancel discards draft
- **Guard:** Do not auto-persist photo deletes/reorders to `editDraft` across sessions; discard draft on edit entry

---

## REG-005 — Copy listing link on all visibility modes

- **Symptom:** Copy button missing on public/private/sold_listed; only for link-only modes
- **Verify:** On `/profile`, check copy control on public, unlisted, private, and sold variants
- **Pass:** Copy exists for every mode (append `?t=` only when link-only needs token)
- **Guard:** Do not gate copy UI only on `needsPrivateShareLink && shareToken`

---

## REG-006 — Sold button size stable

- **Symptom:** Selecting sold inserts eye icon and grows/shifts the button
- **Verify:** On `/profile` toggle sold vs non-sold; button size should not jump
- **Pass:** Eye icon always rendered; active state changes style, not size
- **Guard:** Always show eye in sold control, not only when sold is active

---

## REG-007 — Admin pin vs copy not confused

- **Symptom:** Agents report "copy missing" but mean pin (or reverse)
- **Verify:** `admin` / `agent_admin` see pin; copy is separate. Plain `agent` may lack pin.
- **Pass:** Both controls behave per role; pin does not replace copy
- **Guard:** Pin control ≠ copy control

---

## REG-008 — Next.js `.next` corruption recovery

- **Symptom:** Missing chunk / React Client Manifest / `Cannot find module './xxx.js'`
- **Verify:** If seen: stop dev, clear `frontend/.next`, restart, reopen affected route
- **Pass:** Route loads without manifest/chunk errors
- **Guard:** Do not claim fixed until route reloads clean after cache clear

---

## REG-009 — Unlisted / sold_unlisted share link works

- **Symptom:** Shared `?t=` link 404 for visitors
- **Verify:** Property in unlisted or sold_unlisted with token; open `/property/...?t=TOKEN` logged out
- **Pass:** Detail loads for guest with correct token; fails without token
- **Guard:** Keep `shareToken` for link-only modes; public detail must accept `t`

---

## REG-010 — 3D tour iframe allowed on Vercel frontend

- **Symptom:** Property 3D Tour is blank/blocked on `*.vercel.app`; direct `/v/{id}` on the API still loads
- **Verify:** Open a 3D listing on the Vercel frontend; iframe must show the tour. Check `/v/{id}` CSP `frame-ancestors` includes the Vercel host
- **Pass:** Tour renders inside the listing iframe; CSP allows `https://*.vercel.app`
- **Guard:** After tour-builder `next.config` CSP change, rebuild tour UI (`backend` `npm run build`) before judging the live header

---

## REG-011 — Low-traffic OOM: public cache, map payload, watermark copies

- **Symptom:** Render "exceeded its memory limit" / site freezes daily with < 200 visitors
- **Verify:**
  - Two identical anonymous `GET /api/properties?...&view=map` → second has `X-Cache: HIT`; with `Authorization` there is no `X-Cache`
  - `GET /api/health` shows `memoryMb` and `publicCache` (entries/bytes bounded)
  - `/map` initial load makes **one** `/api/properties` request (no second range fetch without a price/area filter)
  - Property gallery watermarked photos load from `media.vhome.ge/vrgeorgia/wm/v3/...webp` (direct). `/api/media/watermarked` is fallback/create-only (or `download=1` JPEG).
- **Pass:** All four hold; property photos and 360 still load (REG-002, REG-003)
- **Guard:** Do not drop `view: 'map'` from map fetches; do not watermark per request with sharp; do not buffer `/api/media/raw`; do not force every gallery img through `/api/media/watermarked`; do not cache responses for requests with `Authorization`

---

## REG-012 — Lightbox open contain-fit (hit height or width)

- **Symptom:** Newly opened gallery photo stays small (natural size) with empty letterbox on all sides; only after zoom does it reach a viewport edge
- **Verify:** On `/property/...` open the photo lightbox (not zoomed). Portrait must touch top+bottom of the image stage; landscape must touch top+bottom **or** left+right. Measure: img edge flush with stage (gap ≈ 0 on at least one axis).
- **Pass:** On open at scale 1, photo contain-fits the stage (may upscale past natural pixels); letterbox only on the unused axis
- **Guard:** Do not rely on `max-width`/`max-height` alone (they do not upscale). Keep `LightboxZoomImage` `fitSize` contain math; do not clear fit to null on src change in a way that flashes natural size

---

## REG-013 — Property photo upload survives API memory spike

- **Symptom:** Publish shows „სერვერთან კავშირი ვერ მოხერხდა (vrgeorgia-api.onrender.com)“ after the listing is already saved; the card stays without photos until a later retry
- **Verify:** Upload a listing with several photos. Each request sends one photo (`PROPERTY_PHOTO_BATCH_SIZE = 1`). A dropped batch retries for about two minutes on the same property id and does not create a duplicate. WebP variants are not decoded inside that request.
- **Pass:** The listing finishes with its photos, or a retry of the same publish continues the missing ones without a second listing
- **Guard:** Do not raise the photo batch above 1 on this 2 GB API. Keep watermark and derived sharp limits at 1. Do not run `ensureDerivedVariantsForUpload` before the master upload of that request has returned

---

## REG-014 — Tour drafts are not public

- **Symptom:** Anyone can list, open, or delete 3D tour drafts without logging in
- **Verify:** Logged out, `GET /api/tours`, `GET /api/tours/{id}`, and `DELETE /api/tours/{id}` return 401. `GET /api/tours/{id}/published` and `/v/{id}` still load a published tour. A logged-in owner/admin can open the editor.
- **Pass:** Draft list/read/write require a valid session and tour access; the public viewer stays public
- **Guard:** Keep `/api/tours/:id/published` unauthenticated. Editor must wait for the parent login token before calling draft APIs

---

## REG-015 — Watermark text is readable after host change

- **Symptom:** Gallery photos show empty boxes instead of `vhome.ge` in the south-west corner, especially on listings uploaded after the API moved off Render
- **Verify:** Open a recently uploaded property (`/property/...`). The stored copy under `media.vhome.ge/vrgeorgia/wm/v3/...webp` must show the letters `vhome.ge`, not tofu/boxes. Older listings that already had a good mark must stay readable.
- **Pass:** Watermark label is readable Latin text on the checked photos
- **Guard:** Keep the bundled `backend/assets/fonts/LiberationSans-Bold.ttf` and rasterize with sharp `fontfile`. Do not depend on Arial/system fonts or SVG `<text>` alone. Bump `VARIANT_VERSION` when the mark rendering changes so cached copies are not reused

---

## REG-016 — Language cookie redirect stays on the public host

- **Symptom:** After choosing English or Russian, opening `https://vhome.ge/` or `/map` redirects to `https://localhost:3000/en...` and the page fails
- **Verify:** `GET https://vhome.ge/map` with `Cookie: vh_lang=en` and a browser User-Agent. `Location` must be `https://vhome.ge/en/map`, never localhost
- **Pass:** Redirect host is `vhome.ge` and the localized page returns 200
- **Guard:** Middleware redirects must use `Host` / `X-Forwarded-Host`, not `request.nextUrl`, because the Node server listens on `127.0.0.1:3000` behind nginx

---

## REG-017 — Original listing photos are not publicly downloadable

- **Symptom:** Anyone can open `https://media.vhome.ge/vrgeorgia/properties/...` or the R2 `r2.dev` URL and download a listing photo without the watermark
- **Verify:** `GET /api/properties/:id` and the property HTML must not contain `/vrgeorgia/properties/`. Direct GET of a known master URL on `media.vhome.ge` and on the bucket `r2.dev` host must fail. Gallery photos still load from `wm/v3`, cards from `derived/v1`, and 360 from `/api/media/panorama`
- **Pass:** Master URLs are absent from public responses and return a non-200; watermarked gallery, card thumbs, and 360 still load
- **Guard:** Keep masters readable only with R2 credentials. Public API rewrites `photos` / `panoramaPhotos`. `/api/media/raw` must refuse listing masters. Do not re-enable the bucket public development URL

---

## REG-018 — Listing gallery photos stay visible when a wm/v3 copy is missing

- **Symptom:** Listing gallery, photo strip, favorites, and compare show broken images while homepage cards still load
- **Verify:** Open a listing such as `https://vhome.ge/property/...-100632` and `http://localhost:3000/favorites` with saved listings. Gallery and favorite `<img>` sources under `https://media.vhome.ge/vrgeorgia/wm/v3/` must render. A missing copy must not stay a cached 404 for hours. `GET /api/media/watermarked?url=<wm/v3 url>` must return `image/webp`
- **Pass:** Every gallery, favorite, and compare photo is visible; a previously missing `wm/v3` URL returns 200 `image/webp`; master URLs still return non-200
- **Guard:** Favorites and compare load detail payloads, so their cards receive `wm/v3` URLs. `PropertyThumbImage` must fall back to `/api/media/watermarked` for those URLs. Check watermark existence in R2, not with a public HEAD. Do not point the fallback back at the same missing wm URL. Keep Cloudflare Browser Cache TTL on Respect Existing Headers so a 404 is not stored for 4 hours

---

## REG-019 — Saved listings load in the selected site language

- **Symptom:** Site language is KA, but `/favorites` or `/compare` shows English titles and city names such as `House for sale in Tsavkis` / `Tbilisi`
- **Verify:** With the language switcher on KA, open `/favorites` and `/compare` with saved listings. Repeat after switching to EN and RU. Detail requests must include `?lang=` for the selected language. The same listing on the homepage must use that language too
- **Pass:** Titles and cities match the selected language; requests are `/api/properties/:id?lang=ka|en|ru`; switching language reloads the saved listings in the new language
- **Guard:** `getProperty` must receive `apiLang(i18n.language)`. Do not rely on the browser `Accept-Language` header, because that can stay English while the site is Georgian

---

## REG-020 — New listing photos get a wm/v3 copy at upload

- **Symptom:** A freshly uploaded listing gallery is blank or falls back to `/api/media/watermarked` because `https://media.vhome.ge/vrgeorgia/wm/v3/...webp` returns 404
- **Verify:** Upload a listing with at least one regular photo. Before opening the gallery, wait for the post-upload queue, then check the `wm/v3` object in R2. After that, `GET` the public wm URL. Open `/property/...` and confirm every gallery photo loads from `wm/v3`
- **Pass:** Each regular uploaded photo has a `wm/v3` WebP copy without a gallery visit; the public wm URL returns 200 `image/webp`; the gallery shows the photos
- **Guard:** `uploadPropertyPhotosFromFiles` must queue `getOrCreateDisplayVariant` for regular photos after the response, on the same serial chain as derived thumbs. Do not watermark during the upload request. Keep the gallery API fallback for a copy that is still missing. Panoramas stay on `/api/media/panorama`

---

## After checks

```text
Regression:
- REG-000: ...
...
Deploy allowed: yes | no
```
