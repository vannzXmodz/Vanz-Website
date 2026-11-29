import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { DubbingJob, PlatformSettings } from '../shared/types.ts';

let cachedSupabase: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
  );
}

function getSupabaseAdminClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedSupabase) {
    cachedSupabase = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      { auth: { persistSession: false } },
    );
  }
  return cachedSupabase;
}

export async function syncProjectToSupabase(job: DubbingJob): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !job.ownerUid) return;

  try {
    await client.from('video_projects').upsert(
      {
        id: job.jobId,
        user_id: job.ownerUid,
        title: job.title || job.metadata.filename,
        filename: job.metadata.filename,
        stage: job.stage,
        progress: job.progress,
        status_message: job.statusMessage,
        error_message: job.error ?? null,
        failed_step: job.failedStep ?? null,
        dubbing_mode: job.dubbingMode,
        original_volume: job.originalVolume,
        khmer_volume: job.khmerVolume,
        dual_sub_use_khmer_voice: job.dualSubUseKhmerVoice,
        chinese_transcript: job.chineseTranscript ?? null,
        active_model: job.activeModel ?? null,
        duration_sec: job.metadata.duration,
        width: job.metadata.width,
        height: job.metadata.height,
        size_bytes: job.metadata.sizeBytes,
        r2_source_key: job.storageKeys?.sourceKey ?? null,
        r2_audio_key: job.storageKeys?.audioKey ?? null,
        r2_subtitle_key: job.storageKeys?.subtitleKey ?? null,
        r2_output_key: job.storageKeys?.outputKey ?? null,
        storage_provider: job.storageKeys?.provider ?? 'local_workspace',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );
  } catch {
    // Non-fatal external DB sync safeguard
  }
}

export async function syncPlatformSettingsToSupabase(settings: PlatformSettings): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client) return;
  try {
    await client.from('platform_settings').upsert(
      {
        id: 'global',
        enabled_modes: settings.enabledModes,
        max_upload_size_mb: settings.maxUploadSizeMb,
        default_analysis_model: settings.defaultAnalysisModel,
        default_tts_provider: settings.defaultTtsProvider,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );
  } catch {
    // Ignore when table not yet provisioned
  }
}

export async function syncUserProfileToSupabase(profile: {
  uid: string;
  email: string;
  displayName: string;
  preferredLanguage?: string;
  defaultMode?: string;
}): Promise<void> {
  const client = getSupabaseAdminClient();
  if (!client || !profile.uid) return;
  try {
    await client.from('profiles').upsert(
      {
        id: profile.uid,
        email: profile.email,
        display_name: profile.displayName,
        preferred_language: profile.preferredLanguage || 'en',
        default_mode: profile.defaultMode || 'khmer_dub_sub',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' },
    );
  } catch {
    // Non-fatal external DB sync safeguard
  }
}
