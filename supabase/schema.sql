-- Supabase PostgreSQL Production Schema for Chinese Video Khmer AI Dubbing
-- Run this SQL in your Supabase SQL Editor before deploying to Vercel + Cloud Run.

create extension if not exists "pgcrypto";

-- 1. User Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  display_name text not null,
  role text not null default 'user' check (role in ('user', 'admin')),
  preferred_language text not null default 'en' check (preferred_language in ('en', 'km')),
  default_mode text not null default 'khmer_dub_sub' check (default_mode in ('khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub')),
  storage_used_bytes bigint not null default 0 check (storage_used_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Video Projects & Processing History
create table if not exists public.video_projects (
  id text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  filename text not null,
  stage text not null default 'idle',
  progress integer not null default 0 check (progress >= 0 and progress <= 100),
  status_message text not null default '',
  error_message text,
  failed_step text,
  dubbing_mode text not null default 'khmer_dub_sub',
  original_volume numeric(4,2) not null default 0.15,
  khmer_volume numeric(4,2) not null default 1.00,
  dual_sub_use_khmer_voice boolean not null default true,
  chinese_transcript text,
  active_model text,
  duration_sec numeric(10,2) not null default 0,
  width integer not null default 0,
  height integer not null default 0,
  size_bytes bigint not null default 0,
  r2_source_key text,
  r2_audio_key text,
  r2_subtitle_key text,
  r2_output_key text,
  storage_provider text not null default 'local_workspace',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Dialogue Segments & Subtitle Timestamps
create table if not exists public.subtitle_segments (
  id text not null,
  project_id text not null references public.video_projects (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  start_time numeric(10,3) not null check (start_time >= 0),
  end_time numeric(10,3) not null,
  speaker text not null,
  gender text not null check (gender in ('male', 'female')),
  voice_name text not null,
  chinese_text text not null default '',
  khmer_text text not null default '',
  speed numeric(4,2) not null default 1.00,
  audio_status text not null default 'pending',
  audio_duration numeric(10,3),
  audio_size_bytes bigint,
  tts_provider text,
  r2_clip_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, id)
);

-- 4. Cloudflare R2 Storage Object Registry
create table if not exists public.storage_objects (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.video_projects (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  asset_kind text not null check (asset_kind in ('source', 'audio', 'tts_clip', 'subtitle', 'output', 'temp')),
  object_key text not null unique,
  mime_type text not null,
  size_bytes bigint not null default 0,
  created_at timestamptz not null default now()
);

-- 5. Backend Worker Queue & Error Logs
create table if not exists public.processing_errors (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.video_projects (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  step text not null,
  error_message text not null,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);

-- 6. Admin Platform Settings
create table if not exists public.platform_settings (
  id text primary key default 'global',
  enabled_modes text[] not null default array['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'],
  max_upload_size_mb integer not null default 500,
  default_analysis_model text not null default 'gemini-2.5-flash',
  default_tts_provider text not null default 'edge-km-neural',
  updated_at timestamptz not null default now()
);

-- Row-Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.video_projects enable row level security;
alter table public.subtitle_segments enable row level security;
alter table public.storage_objects enable row level security;
alter table public.processing_errors enable row level security;
alter table public.platform_settings enable row level security;

create policy "Users can view own profile" on public.profiles
  for select using (auth.uid() = id);
create policy "Users can update own profile" on public.profiles
  for update using (auth.uid() = id);

create policy "Users manage own projects" on public.video_projects
  for all using (auth.uid() = user_id);

create policy "Users manage own segments" on public.subtitle_segments
  for all using (auth.uid() = user_id);

create policy "Users manage own storage objects" on public.storage_objects
  for all using (auth.uid() = user_id);

create policy "Users read own errors" on public.processing_errors
  for select using (auth.uid() = user_id);

create policy "Anyone can read platform settings" on public.platform_settings
  for select using (true);
