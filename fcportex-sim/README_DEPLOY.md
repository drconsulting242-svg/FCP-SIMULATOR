# FC Port Ex – GCR Improvement Simulator (SIM+) – Deploy Guide

## Option A: Vercel (Recommended, fastest)
1. Create a new GitHub repo and upload this folder (or import directly in Vercel).
2. In Vercel, click **New Project** → select the repo.
3. Settings will auto-detect Vite via `vercel.json`:
   - Install: `npm ci || npm install`
   - Build: `npm run build`
   - Output: `dist`
4. Deploy → you'll get a live URL in ~1–2 minutes.

## Option B: Netlify
1. Create a Netlify site, connect to the repo or **Deploy from Git**.
2. Build command: `npm run build` — Publish directory: `dist`.
3. `netlify.toml` is included for SPA routing.

## Option C: Docker (any server)
```bash
docker build -t fcportex-sim .
docker run -p 8080:80 fcportex-sim
# open http://localhost:8080
```

## Environment / Maps
- For **Live Camera → Google Maps** embeds, add your API key in the UI where prompted.

## Troubleshooting
- If CSV downloads don't prompt in iFrames, open the app in a new tab or disable popup blockers.
- If Vercel build fails: ensure `package.json` exists at project root with `build` script.
- If Tailwind is used but not visible, verify PostCSS/Tailwind configs are in repo (or use CDN styles).

---

This package is generated from your current working build and is ready for hosting.