# Vhome frontend on Vercel

The Next.js frontend runs on Vercel (project `vhome`, region `fra1`, production branch `master`). The API and tour builder stay on Render.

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

## Cloudflare cutover (done 2026-12-07)

Vercel domains: `vhome.ge` serves Production; `www.vhome.ge`, `vrgeorgia.ge` and `www.vrgeorgia.ge` are 308 redirects to `vhome.ge` (path and query kept).

Cloudflare DNS, all **DNS only** (grey cloud). Vercel issues the certificates; proxying breaks issuance:

| Zone | Name | Type | Target |
|------|------|------|--------|
| vhome.ge | `@` | CNAME | `ec717fd1774c0034.vercel-dns-017.com` |
| vhome.ge | `www` | CNAME | `ec717fd1774c0034.vercel-dns-017.com` |
| vrgeorgia.ge | `@` | CNAME | `ec717fd1774c0034.vercel-dns-017.com` |
| vrgeorgia.ge | `www` | CNAME | `ec717fd1774c0034.vercel-dns-017.com` |

Do not touch `media.vhome.ge` (R2), `share.vhome.ge` (Tunnel), MX or TXT records.

The Render service `vrgeorgia-frontend` is **suspended**, not deleted, and keeps its custom domains.

### Rollback

1. Render → `vrgeorgia-frontend` → Resume, wait for Live.
2. Cloudflare: set the four records above back to CNAME `vrgeorgia-frontend.onrender.com`, Proxied.

### New preview hosts

Add the `https://<project>.vercel.app` origin to Render `vrgeorgia-api` `ALLOWED_ORIGINS` before testing a new preview host; credentialed API calls fail without it.

## What stays on Render

- `vrgeorgia-api` — Express API, uploads, 3D tour UI (`/v/...`)
- Tour builder is unchanged in this step
