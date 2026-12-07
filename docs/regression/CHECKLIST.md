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

- **Symptom:** Broken images on property detail or profile cards
- **Verify:** Open a property with photos (`/property/...`); thumbs and main image load
- **Pass:** No broken listing images on the checked property
- **Guard:** Prefer R2 / CF image URLs; watch transform quota failures

---

## REG-003 — 360 / virtual tour panorama loads

- **Symptom:** Panorama cannot be loaded / tour blank
- **Verify:** Open a property (or tour-builder scene) with panorama; PSV/tour loads the image
- **Pass:** Panorama texture loads (no CORS/WebGL load error)
- **Guard:** R2 often has no CORS for WebGL — use `/api/media/raw` (or equivalent proxy) in tour + frontend panorama resolvers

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

## After checks

```text
Regression:
- REG-000: ...
...
Deploy allowed: yes | no
```
