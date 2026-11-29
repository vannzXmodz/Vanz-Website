# Chinese Video Khmer AI Dubbing Platform

A production-oriented AI video translation and Cambodian Khmer dubbing SaaS platform. Upload Mandarin Chinese videos (`MP4`, `MOV`, `WEBM` up to 500 MB via 2 MB resumable chunked uploads) or import supported video links, transcribe speech, translate into natural Cambodian Khmer, synthesize male and female Cambodian Khmer voices, edit aligned timelines, and render dubbed MP4 and `.SRT`/`.ASS` outputs.

## Architecture

- **Frontend (React 19 + Vite + Tailwind CSS)**:
  - 14 routes (`/`, `/login`, `/register`, `/dashboard`, `/translator`, `/upload`, `/editor/translation`, `/editor/subtitles`, `/preview`, `/export`, `/history`, `/storage`, `/settings`, `/admin`)
  - English & Cambodian Khmer (`EN` / `ខ្មែរ`) bilingual UI
  - Firebase Authentication (Google Sign-In + Email/Password) & Firestore sync (`firebase-applet-config.json` + `firestore.rules`)
- **Backend (Node.js + Express + FFmpeg)**:
  - Persistent worker queue (`MAX_CONCURRENT_WORKERS = 2`), resumable chunked upload handler, SSRF-safe URL import, Gemini AI transcription/translation with HTTP 503 exponential backoff + model fallback, Khmer Neural TTS (`edge-km-neural` + fallback), and FFmpeg audio ducking + Khmer subtitle burn-in.
  - Optional Cloudflare R2 S3-compatible object storage (`src/server/r2StorageService.ts`)
  - Optional Supabase PostgreSQL mirror (`supabase/schema.sql`, `src/server/supabaseStore.ts`)

## Local Development

1. Configure `.env` from `.env.example` (set `GEMINI_API_KEY`, optional `R2_*`, optional `SUPABASE_*`).
2. Install dependencies: `npm install`
3. Start full-stack dev server on port 3000: `npm run dev`
4. Run tests: `npx tsx --test src/shared/*.test.ts src/server/*.test.ts`
5. Build for production: `npm run build`

## Public Cloud Deployment

### 1. Backend on Google Cloud Run (supports FFmpeg + 500 MB chunked uploads)
```bash
gcloud run deploy khmer-dubbing-api \
  --source . \
  --platform managed \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --timeout 600 \
  --set-env-vars "NODE_ENV=production,GEMINI_API_KEY=...,MEDIA_SIGNING_SECRET=...,APP_URL=https://your-domain.com"
```

### 2. Frontend on Vercel
1. Connect repository to Vercel (`vercel.json` is preconfigured for all 14 SPA routes).
2. Set environment variable `VITE_API_BASE_URL` to your Cloud Run URL (e.g. `https://khmer-dubbing-api-xxxx.a.run.app`).
3. Add your Vercel/custom domain to `ALLOWED_ORIGINS` on Cloud Run and Authorized Domains in Firebase Authentication.

### 3. Cloudflare R2 & Supabase PostgreSQL (Optional External Production Extensions)
- Run `supabase/schema.sql` in the Supabase SQL Editor and set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_JWT_SECRET`.
- Create a Cloudflare R2 bucket and set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_BUCKET_NAME`.
