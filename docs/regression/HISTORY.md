# Regression history

Short log of issues that already bit us. Newest first.

## 2026-12 — Vercel frontend blocked 3D tour iframe (REG-010)

- **Seen:** `vhome-mocha.vercel.app` listing 3D Tour stayed blank; API `/v/{id}` opened directly
- **Cause:** Tour CSP `frame-ancestors` listed vhome.ge / Render frontend, not Vercel hosts
- **Fix / Guard:** Allow Vercel hosts in tour-builder CSP; rebuild tour UI so Next headers update

## 2026-11 — Edit draft auto-saved photo deletes (REG-004)

- **Seen:** Edit delete photos without Save; reopen (even other PC) still showed deletes; public page unchanged
- **Cause:** `updateProperty(..., { draft: true })` on every photo delete/reorder; `for-edit` overlaid `editDraft`
- **Fix:** Local-only photo mutations until Save; discard draft on edit page load; staged uploads discarded if unsaved

## 2026-11 — Tour / panorama CORS on R2 (REG-003)

- **Seen:** Panorama cannot be loaded after Cloudinary → R2
- **Cause:** `media.vhome.ge` without CORS for WebGL/PSV
- **Fix:** Proxy via `/api/media/raw` in tour-builder + frontend panorama URL resolution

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
