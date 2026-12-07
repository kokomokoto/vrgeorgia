# Vhome frontend on Vercel

This branch prepares the Next.js frontend to run on Vercel while the API and tour builder stay on Render.

Do not switch `vhome.ge` DNS until the Vercel preview URL loads home, map, a listing, login, and admin.

## Why the Render frontend died

The public site runs as one always-on Node process on Render Starter (**512 MB RAM**). Next.js keeps page HTML, middleware, image work, and in-memory caches in that same process. Memory climbed to the **512 MB cap**. Render then stopped serving the app. Unlike an OOM kill + auto-restart, this time the instance stayed wedged, so the site stayed down until a manual restart.

300 unique visitors is enough: each request is full SSR (layout fetches home design + locales, middleware may fetch listing metadata). The visitor count is not the limit — **512 MB is**.

## Vercel project settings

1. Import `kotovakotokoto/vrgeorgia` (or the current GitHub repo).
2. **Root Directory:** `frontend`
3. Framework: Next.js (from `frontend/vercel.json`)
4. Node.js: **22.x**
5. Add these Environment Variables (Production + Preview) from `frontend/.env.vercel.example`. `NEXT_PUBLIC_*` is baked in at build time:

```
NEXT_PUBLIC_API_BASE=https://vrgeorgia-api.onrender.com
NEXT_PUBLIC_API_URL=https://vrgeorgia-api.onrender.com/api
NEXT_PUBLIC_SITE_URL=https://vhome.ge
NEXT_PUBLIC_R2_PUBLIC_BASE_URL=https://media.vhome.ge
NEXT_PUBLIC_TOUR_BUILDER_URL=https://vrgeorgia-api.onrender.com
NEXT_PUBLIC_GA_ID=
```
6. Deploy. Open the `*.vercel.app` URL and check:
   - `/`
   - `/map`
   - a property page
   - `/login`
   - `/admin`
   - language switch (`/en`, `/ru`)
   - a 3D tour iframe (tour UI still on `vrgeorgia-api.onrender.com`)

## Cloudflare cutover (later)

Keep Render frontend running until Vercel is verified.

- Point `vhome.ge` (and `www`) to Vercel.
- Leave `vrgeorgia-api.onrender.com` as the API / tour host.
- Before testing the preview, add the `https://<project>.vercel.app` origin to Render `vrgeorgia-api` `ALLOWED_ORIGINS`. Login and other credentialed API calls fail without it. After `vhome.ge` points at Vercel, the existing `https://vhome.ge` origin is enough.
- After cutover, stop or downsize the Render frontend service.

## What stays on Render

- `vrgeorgia-api` — Express API, uploads, 3D tour UI (`/v/...`)
- Tour builder is unchanged in this step
