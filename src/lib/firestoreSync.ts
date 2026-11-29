import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type {
  AdminUserSummary,
  AppLanguage,
  DubbingJob,
  DubbingMode,
  GeminiVoiceName,
  PlatformSettings,
  UserProfileRecord,
} from '../shared/types';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  PRIMARY_ADMIN_EMAIL,
} from './firebase';

const VALID_VOICES: readonly GeminiVoiceName[] = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'id';
}

function safeNumber(val: unknown, fallback = 0, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizeVoiceName(val: unknown, gender: 'male' | 'female'): GeminiVoiceName {
  if (typeof val === 'string' && VALID_VOICES.includes(val as GeminiVoiceName)) {
    return val as GeminiVoiceName;
  }
  return gender === 'female' ? 'Kore' : 'Charon';
}

export async function ensureUserProfileInFirestore(
  user: User,
  overrides?: Partial<{
    displayName: string;
    preferredLanguage: AppLanguage;
    defaultMode: DubbingMode;
  }>,
): Promise<UserProfileRecord> {
  const email = (user.email || '').trim().toLowerCase();
  const displayNameCandidate = (
    overrides?.displayName?.trim() ||
    user.displayName?.trim() ||
    email.split('@')[0] ||
    'Creator'
  ).slice(0, 100);

  const fallback: UserProfileRecord = {
    uid: user.uid,
    email,
    displayName: displayNameCandidate,
    preferredLanguage: overrides?.preferredLanguage ?? 'en',
    defaultMode: overrides?.defaultMode ?? 'khmer_dub_sub',
    storageUsedBytes: 0,
    totalProjects: 0,
    isAdmin: email === PRIMARY_ADMIN_EMAIL,
  };

  if (!user.emailVerified) {
    return fallback;
  }

  const profilePath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  let snap;
  try {
    snap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  try {
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName: fallback.displayName,
        preferredLanguage: fallback.preferredLanguage,
        defaultMode: fallback.defaultMode,
        storageUsedBytes: 0,
        totalProjects: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return fallback;
    }

    const data = snap.data() as Record<string, unknown>;
    const existingName =
      typeof data.displayName === 'string' && data.displayName.trim()
        ? data.displayName
        : fallback.displayName;

    const nextDisplayName =
      overrides?.displayName?.trim().slice(0, 100) ||
      (user.displayName?.trim() && existingName === email.split('@')[0]
        ? user.displayName.trim().slice(0, 100)
        : existingName);

    if (nextDisplayName !== existingName) {
      await updateDoc(ref, {
        displayName: nextDisplayName,
        updatedAt: serverTimestamp(),
      });
    }

    return {
      uid: user.uid,
      email: typeof data.email === 'string' ? data.email : email,
      displayName: nextDisplayName,
      preferredLanguage: data.preferredLanguage === 'km' ? 'km' : 'en',
      defaultMode:
        data.defaultMode === 'khmer_dub' ||
        data.defaultMode === 'khmer_sub' ||
        data.defaultMode === 'khmer_dub_sub' ||
        data.defaultMode === 'dual_sub'
          ? data.defaultMode
          : 'khmer_dub_sub',
      storageUsedBytes: typeof data.storageUsedBytes === 'number' ? data.storageUsedBytes : 0,
      totalProjects: typeof data.totalProjects === 'number' ? data.totalProjects : 0,
      isAdmin: email === PRIMARY_ADMIN_EMAIL,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export async function updateUserProfilePreferences(
  uid: string,
  patch: Partial<{
    displayName: string;
    preferredLanguage: AppLanguage;
    defaultMode: DubbingMode;
    storageUsedBytes: number;
    totalProjects: number;
  }>,
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const profilePath = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    await updateDoc(ref, {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, profilePath);
  }
}

export async function syncUserStatsToFirestore(
  uid: string,
  totalProjects: number,
  storageUsedBytes: number,
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || user.uid !== uid) return;
  const profilePath = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      totalProjects: Math.max(0, Math.min(100000, Math.round(totalProjects))),
      storageUsedBytes: Math.max(0, Math.min(1099511627776, Math.round(storageUsedBytes))),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, profilePath);
  }
}

export async function syncJobToFirestore(job: DubbingJob): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || job.jobId === 'demo_preview') return;

  const projectId = sanitizeId(job.jobId);
  const projectPath = `projects/${projectId}`;
  const ref = doc(db, 'projects', projectId);

  let existingSnap;
  try {
    existingSnap = await getDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, projectPath);
  }

  try {
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        projectId,
        ownerUid: user.uid,
        ownerEmail: (user.email || '').slice(0, 320),
        title: (job.title || job.metadata.filename || 'Chinese Video Project').slice(0, 200),
        filename: (job.metadata.filename || 'video.mp4').slice(0, 255),
        stage: job.stage,
        progress: Math.round(safeNumber(job.progress, 0, 0, 100)),
        statusMessage: (job.statusMessage || 'Ready').slice(0, 500),
        ...(job.error ? { errorMessage: job.error.slice(0, 1000) } : {}),
        ...(job.failedStep ? { failedStep: job.failedStep.slice(0, 40) } : {}),
        dubbingMode: job.dubbingMode,
        originalVolume: safeNumber(job.originalVolume, 0.15, 0, 1),
        khmerVolume: safeNumber(job.khmerVolume, 1, 0, 1.5),
        dualSubUseKhmerVoice: Boolean(job.dualSubUseKhmerVoice),
        ...(job.chineseTranscript
          ? { chineseTranscript: job.chineseTranscript.slice(0, 50000) }
          : {}),
        ...(job.activeModel ? { activeModel: job.activeModel.slice(0, 120) } : {}),
        durationSec: safeNumber(job.metadata.duration, 0, 0, 43200),
        width: Math.round(safeNumber(job.metadata.width, 0, 0, 8192)),
        height: Math.round(safeNumber(job.metadata.height, 0, 0, 8192)),
        sizeBytes: Math.round(safeNumber(job.metadata.sizeBytes, 0, 0, 5368709120)),
        ...(job.storageKeys?.sourceKey ? { r2SourceKey: job.storageKeys.sourceKey.slice(0, 500) } : {}),
        ...(job.storageKeys?.audioKey ? { r2AudioKey: job.storageKeys.audioKey.slice(0, 500) } : {}),
        ...(job.storageKeys?.subtitleKey
          ? { r2SubtitleKey: job.storageKeys.subtitleKey.slice(0, 500) }
          : {}),
        ...(job.storageKeys?.outputKey ? { r2OutputKey: job.storageKeys.outputKey.slice(0, 500) } : {}),
        storageProvider: job.storageKeys?.provider ?? 'local_workspace',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = existingSnap.data() as Record<string, unknown>;
      if (existingData.stage === 'completed') {
        return;
      }
      await updateDoc(ref, {
        stage: job.stage,
        progress: Math.round(safeNumber(job.progress, 0, 0, 100)),
        statusMessage: (job.statusMessage || 'Ready').slice(0, 500),
        ...(job.error ? { errorMessage: job.error.slice(0, 1000) } : {}),
        ...(job.failedStep ? { failedStep: job.failedStep.slice(0, 40) } : {}),
        ...(job.chineseTranscript
          ? { chineseTranscript: job.chineseTranscript.slice(0, 50000) }
          : {}),
        ...(job.activeModel ? { activeModel: job.activeModel.slice(0, 120) } : {}),
        ...(job.storageKeys?.sourceKey ? { r2SourceKey: job.storageKeys.sourceKey.slice(0, 500) } : {}),
        ...(job.storageKeys?.audioKey ? { r2AudioKey: job.storageKeys.audioKey.slice(0, 500) } : {}),
        ...(job.storageKeys?.subtitleKey
          ? { r2SubtitleKey: job.storageKeys.subtitleKey.slice(0, 500) }
          : {}),
        ...(job.storageKeys?.outputKey ? { r2OutputKey: job.storageKeys.outputKey.slice(0, 500) } : {}),
        storageProvider: job.storageKeys?.provider ?? 'local_workspace',
        updatedAt: serverTimestamp(),
      });
    }

    if (job.segments.length > 0) {
      const segCollection = collection(db, 'projects', projectId, 'segments');
      const existingSegSnap = await getDocs(
        query(segCollection, where('ownerUid', '==', user.uid)),
      );
      const existingSegIds = new Set(existingSegSnap.docs.map((d) => d.id));

      const batch = writeBatch(db);
      for (const seg of job.segments.slice(0, 120)) {
        const segId = sanitizeId(seg.id);
        const segRef = doc(db, 'projects', projectId, 'segments', segId);
        const gender = seg.gender === 'female' ? 'female' : 'male';
        const voiceName = sanitizeVoiceName(seg.voiceName, gender);
        const startTime = safeNumber(seg.startTime, 0, 0, 43200);
        const endTime = Math.max(startTime, safeNumber(seg.endTime, startTime + 1, 0, 43200));

        const mutableFields = {
          startTime,
          endTime,
          speaker: (seg.speaker || 'Speaker').slice(0, 80),
          gender,
          voiceName,
          chineseText: (seg.chineseText || '').slice(0, 4000),
          khmerText: (seg.khmerText || '').slice(0, 4000),
          speed: safeNumber(seg.speed, 1, 0.5, 2.0),
          audioStatus: seg.audioStatus,
          ...(typeof seg.audioDuration === 'number' && Number.isFinite(seg.audioDuration)
            ? { audioDuration: Math.max(0, seg.audioDuration) }
            : {}),
          ...(typeof seg.audioSizeBytes === 'number' && Number.isFinite(seg.audioSizeBytes)
            ? { audioSizeBytes: Math.max(0, Math.round(seg.audioSizeBytes)) }
            : {}),
          ...(seg.ttsProvider ? { ttsProvider: seg.ttsProvider.slice(0, 100) } : {}),
          ...(seg.r2ClipKey ? { r2ClipKey: seg.r2ClipKey.slice(0, 500) } : {}),
          updatedAt: serverTimestamp(),
        };

        if (existingSegIds.has(segId)) {
          batch.update(segRef, mutableFields);
        } else {
          batch.set(segRef, {
            segmentId: segId,
            ownerUid: user.uid,
            ...mutableFields,
            createdAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, projectPath);
  }
}

export async function deleteProjectFromFirestore(jobId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const projectId = sanitizeId(jobId);
  const projectPath = `projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, projectPath);
  }
}

export async function listUserProjectsFromFirestore(uid: string): Promise<number> {
  const projectsPath = 'projects';
  try {
    const q = query(collection(db, projectsPath), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    return snap.size;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, projectsPath);
  }
}

export async function listAllUsersFromFirestore(): Promise<AdminUserSummary[]> {
  const usersPath = 'users';
  try {
    const snap = await getDocs(collection(db, usersPath));
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const updatedTs = (data.updatedAt as { toMillis?: () => number } | undefined)?.toMillis?.();
      return {
        uid: typeof data.uid === 'string' ? data.uid : d.id,
        email: typeof data.email === 'string' ? data.email : '',
        displayName: typeof data.displayName === 'string' ? data.displayName : 'Creator',
        projectCount: typeof data.totalProjects === 'number' ? data.totalProjects : 0,
        storageBytes: typeof data.storageUsedBytes === 'number' ? data.storageUsedBytes : 0,
        lastActiveAt: typeof updatedTs === 'number' ? updatedTs : Date.now(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, usersPath);
  }
}

export async function loadPlatformConfigFromFirestore(): Promise<PlatformSettings | null> {
  const path = 'platformConfig/global';
  try {
    const snap = await getDoc(doc(db, 'platformConfig', 'global'));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      enabledModes: Array.isArray(data.enabledModes)
        ? (data.enabledModes as DubbingMode[])
        : ['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'],
      maxUploadSizeMb: typeof data.maxUploadSizeMb === 'number' ? data.maxUploadSizeMb : 500,
      defaultAnalysisModel:
        typeof data.defaultAnalysisModel === 'string'
          ? data.defaultAnalysisModel
          : 'gemini-2.5-flash',
      defaultTtsProvider:
        typeof data.defaultTtsProvider === 'string'
          ? data.defaultTtsProvider
          : 'edge-km-neural',
      updatedAt: Date.now(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function savePlatformConfigToFirestore(settings: PlatformSettings): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const path = 'platformConfig/global';
  try {
    await setDoc(doc(db, 'platformConfig', 'global'), {
      enabledModes: settings.enabledModes,
      maxUploadSizeMb: settings.maxUploadSizeMb,
      defaultAnalysisModel: settings.defaultAnalysisModel,
      defaultTtsProvider: settings.defaultTtsProvider,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
