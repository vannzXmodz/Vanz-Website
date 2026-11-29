import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar } from './components/TopBar';
import { AuthProvider, useAuth } from './context/AuthContext';
import { syncJobToFirestore } from './lib/firestoreSync';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { AuthPages } from './pages/AuthPages';
import { DashboardPage } from './pages/DashboardPage';
import { HistoryPage } from './pages/HistoryPage';
import { LandingPage } from './pages/LandingPage';
import { SettingsPage } from './pages/SettingsPage';
import { StoragePage } from './pages/StoragePage';
import { TranslatorWorkspace } from './pages/TranslatorWorkspace';
import {
  computeRealPipelineProgress,
  sanitizeModelConfig,
  setPipelineStepStatus,
} from './shared/pipelineUtils';
import { MAX_VIDEO_SIZE_BYTES, resolveTimelineConflicts } from './shared/subtitles';
import type {
  DubbingJob,
  DubbingMode,
  GeminiVoiceName,
  ModelConfig,
  VoiceGender,
} from './shared/types';
import {
  buildDubbedMp4Filename,
  cancelJob,
  cancelUploadById,
  cancelUrlImport,
  createManualSegment,
  createResumableUploader,
  downloadAssetViaAuthFetch,
  fetchJobState,
  fetchUploadConfig,
  fetchUrlImportStatus,
  loadSampleVideoJob,
  patchSegment,
  prepareAndDownloadJobMp4,
  regenerateSegmentVoice,
  removeSegment,
  renderFinalMp4,
  ResumableUploadError,
  retryFailedTtsJob,
  retryJobNow,
  startAnalyzeJob,
  startUrlImport,
  triggerAnchorDownload,
  updateJobModels,
  updateJobSettings,
  type PreparedMp4Download,
  type UploadTransferProgress,
  type UrlImportProgress,
} from './utils/apiClient';
import { createDemoJobPreset } from './utils/demoPreset';

function AppShell() {
  const { user, loading, route, navigate, platformSettings } = useAuth();

  const [job, setJob] = useState<DubbingJob | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('demo') === '1') {
        return createDemoJobPreset();
      }
    }
    return null;
  });

  const [isUploading, setIsUploading] = useState(false);
  const [isUploadPaused, setIsUploadPaused] = useState(false);
  const [uploadTransfer, setUploadTransfer] = useState<UploadTransferProgress | null>(null);
  const [maxUploadBytes, setMaxUploadBytes] = useState<number>(MAX_VIDEO_SIZE_BYTES);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [resumableUploadId, setResumableUploadId] = useState<string | undefined>(undefined);
  const [isImportingUrl, setIsImportingUrl] = useState(false);
  const [urlImportProgress, setUrlImportProgress] = useState<UrlImportProgress | null>(null);
  const [lastAttemptedUrl, setLastAttemptedUrl] = useState<string | null>(null);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [seekTarget, setSeekTarget] = useState<{ time: number; seq: number } | null>(null);
  const [previewSource, setPreviewSource] = useState<'source' | 'output'>('source');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDownloadingMp4, setIsDownloadingMp4] = useState(false);
  const [mp4DownloadPercent, setMp4DownloadPercent] = useState<number>(0);
  const [preparedDownload, setPreparedDownload] = useState<PreparedMp4Download | null>(null);
  const [mp4DownloadError, setMp4DownloadError] = useState<string | null>(null);

  const uploaderRef = useRef<ReturnType<typeof createResumableUploader> | null>(null);
  const activeImportIdRef = useRef<string | null>(null);
  const actionInFlightRef = useRef(false);

  const isBusy = Boolean(
    job &&
      (job.stage === 'extracting_audio' ||
        job.stage === 'transcribing' ||
        job.stage === 'translating' ||
        job.stage === 'synthesizing_tts' ||
        job.stage === 'syncing_audio' ||
        job.stage === 'rendering'),
  );

  useEffect(() => {
    void fetchUploadConfig()
      .then((cfg) => {
        if (cfg.maxVideoSizeBytes > 0) {
          setMaxUploadBytes(cfg.maxVideoSizeBytes);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (platformSettings.maxUploadSizeMb > 0) {
      setMaxUploadBytes(platformSettings.maxUploadSizeMb * 1024 * 1024);
    }
  }, [platformSettings.maxUploadSizeMb]);

  // Sync active real job changes to Firestore when signed in & verified
  useEffect(() => {
    if (!user || !job || job.jobId === 'demo_preview') return;
    void syncJobToFirestore(job).catch(() => {});
  }, [user, job?.jobId, job?.stage, job?.progress, job?.updatedAt]);

  // Poll job state while pipeline, backoff countdown, or rendering is running
  useEffect(() => {
    if (!job || job.jobId === 'demo_preview') return;
    const active =
      job.stage === 'extracting_audio' ||
      job.stage === 'transcribing' ||
      job.stage === 'translating' ||
      job.stage === 'synthesizing_tts' ||
      job.stage === 'syncing_audio' ||
      job.stage === 'rendering' ||
      Boolean(job.retryState?.waitingForRetry);

    if (!active) return;

    const intervalMs = job.retryState?.waitingForRetry ? 500 : 650;
    const timer = window.setInterval(() => {
      void fetchJobState(job.jobId)
        .then((latest) => {
          setJob(latest);
          if (latest.stage === 'completed' && latest.outputVideoUrl) {
            setPreviewSource('output');
          }
        })
        .catch(() => {});
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [job?.jobId, job?.stage, job?.retryState?.waitingForRetry]);

  const handleLaunchDemo = () => {
    setJob(createDemoJobPreset());
    setPreviewSource('source');
    setCurrentTime(0);
    navigate('/translator');
  };

  const runChunkedUpload = async (file: File, resumeId?: string) => {
    setUploadError(null);
    setLastAttemptedUrl(null);
    setPendingUploadFile(file);
    setIsUploadPaused(false);
    setIsUploading(true);

    const uploader = createResumableUploader(
      file,
      (progress) => {
        setUploadTransfer(progress);
        if (progress.uploadId) {
          setResumableUploadId(progress.uploadId);
        }
      },
      resumeId,
    );
    uploaderRef.current = uploader;

    try {
      const createdJob = await uploader.start();
      setPendingUploadFile(null);
      setResumableUploadId(undefined);
      setUploadTransfer(null);
      setIsUploadPaused(false);
      setJob(createdJob);
      setPreviewSource('source');
      setCurrentTime(0);
      navigate('/translator');

      try {
        const { job: startedJob } = await startAnalyzeJob(createdJob.jobId, false);
        setJob(startedJob);
      } catch {
        // Keep createdJob ready for manual start
      }
    } catch (err) {
      if (err instanceof ResumableUploadError) {
        if (err.uploadId) {
          setResumableUploadId(err.uploadId);
        }
        if (err.isCancelled) {
          setPendingUploadFile(null);
          setResumableUploadId(undefined);
          setUploadTransfer(null);
          setIsUploadPaused(false);
          return;
        }
        if (err.isPaused) {
          setIsUploadPaused(true);
          return;
        }
        if (!err.resumable) {
          setResumableUploadId(undefined);
        }
        setUploadError(err.message);
      } else {
        setUploadError(err instanceof Error ? err.message : 'Unable to complete video upload.');
      }
    } finally {
      setIsUploading(false);
      uploaderRef.current = null;
    }
  };

  const handleFileSelected = async (file: File) => {
    setResumableUploadId(undefined);
    setUploadTransfer(null);
    await runChunkedUpload(file);
  };

  const handlePauseUpload = () => {
    uploaderRef.current?.pause();
  };

  const handleResumeUpload = () => {
    if (!pendingUploadFile) return;
    void runChunkedUpload(pendingUploadFile, resumableUploadId);
  };

  const handleRetryUpload = () => {
    if (!pendingUploadFile) return;
    void runChunkedUpload(pendingUploadFile, resumableUploadId);
  };

  const handleImportUrl = async (url: string) => {
    setUploadError(null);
    setLastAttemptedUrl(url);
    setPendingUploadFile(null);
    setResumableUploadId(undefined);
    setIsImportingUrl(true);
    setUrlImportProgress({
      importId: 'pending',
      url,
      status: 'validating',
      stageLabel: 'Validating URL...',
      progress: 4,
      bytesDownloaded: 0,
    });

    try {
      const session = await startUrlImport(url);
      activeImportIdRef.current = session.importId;
      setUrlImportProgress(session);

      while (activeImportIdRef.current === session.importId) {
        const latest = await fetchUrlImportStatus(session.importId);
        if (activeImportIdRef.current !== session.importId) return;
        setUrlImportProgress(latest);

        if (latest.status === 'completed' && latest.job) {
          setJob(latest.job);
          setPreviewSource('source');
          setCurrentTime(0);
          setLastAttemptedUrl(null);
          navigate('/translator');
          try {
            const { job: startedJob } = await startAnalyzeJob(latest.job.jobId, false);
            setJob(startedJob);
          } catch {
            // Keep imported job ready
          }
          return;
        }
        if (latest.status === 'cancelled') {
          return;
        }
        if (latest.status === 'error') {
          setUploadError(latest.error || 'Unable to retrieve video from this link.');
          return;
        }

        await new Promise((resolve) => window.setTimeout(resolve, 350));
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to retrieve video from this link.');
    } finally {
      activeImportIdRef.current = null;
      setIsImportingUrl(false);
      setUrlImportProgress(null);
    }
  };

  const handleCancelUrlImport = () => {
    const currentId = activeImportIdRef.current;
    activeImportIdRef.current = null;
    setIsImportingUrl(false);
    setUrlImportProgress(null);
    if (currentId && currentId !== 'pending') {
      void cancelUrlImport(currentId).catch(() => {});
    }
  };

  const handleLoadSample = async () => {
    if (!user) {
      handleLaunchDemo();
      return;
    }
    setUploadError(null);
    setLastAttemptedUrl(null);
    setPendingUploadFile(null);
    setResumableUploadId(undefined);
    setIsLoadingSample(true);
    try {
      const sampleJob = await loadSampleVideoJob();
      setJob(sampleJob);
      setPreviewSource('source');
      setCurrentTime(0);
      navigate('/translator');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to load sample video.');
    } finally {
      setIsLoadingSample(false);
    }
  };

  const handleCancelUpload = () => {
    void uploaderRef.current?.cancel();
    if (!uploaderRef.current && resumableUploadId) {
      void cancelUploadById(resumableUploadId);
    }
    uploaderRef.current = null;
    setIsUploading(false);
    setIsUploadPaused(false);
    setUploadTransfer(null);
    setPendingUploadFile(null);
    setResumableUploadId(undefined);
    setUploadError(null);
  };

  const handleResetToUpload = () => {
    if (isBusy) return;
    setJob(null);
    setUploadError(null);
    setLastAttemptedUrl(null);
    setPendingUploadFile(null);
    setResumableUploadId(undefined);
    setUploadTransfer(null);
    setIsUploadPaused(false);
    setCurrentTime(0);
    setPreviewSource('source');
    navigate('/upload');
  };

  const handleSeekTo = useCallback((time: number) => {
    setSeekTarget((prev) => ({ time, seq: (prev?.seq ?? 0) + 1 }));
    setCurrentTime(time);
  }, []);

  const handleSelectMode = async (mode: DubbingMode) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      setJob({ ...job, dubbingMode: mode });
      return;
    }
    try {
      const updated = await updateJobSettings(job.jobId, { dubbingMode: mode });
      setJob(updated);
    } catch (err) {
      setJob({ ...job, error: err instanceof Error ? err.message : 'Failed to update mode.' });
    }
  };

  const handleToggleDualSubVoice = async (useKhmerVoice: boolean) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      setJob({ ...job, dualSubUseKhmerVoice: useKhmerVoice });
      return;
    }
    try {
      const updated = await updateJobSettings(job.jobId, {
        dualSubUseKhmerVoice: useKhmerVoice,
      });
      setJob(updated);
    } catch (err) {
      setJob({ ...job, error: err instanceof Error ? err.message : 'Failed to update setting.' });
    }
  };

  const handleUpdateVolumes = async (originalVolume: number, khmerVolume: number) => {
    if (!job) return;
    setJob((prev) => (prev ? { ...prev, originalVolume, khmerVolume } : prev));
    if (job.jobId === 'demo_preview') return;
    try {
      await updateJobSettings(job.jobId, { originalVolume, khmerVolume });
    } catch {
      // Keep smooth local slider
    }
  };

  const handleStartAnalyze = async (forceRestart = false) => {
    if (!job || job.jobId === 'demo_preview') return;
    if (actionInFlightRef.current || isBusy) return;
    actionInFlightRef.current = true;
    setIsSubmitting(true);
    setPreviewSource('source');
    try {
      const { job: startedJob } = await startAnalyzeJob(job.jobId, forceRestart);
      setJob(startedJob);
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stage: 'error',
              error: err instanceof Error ? err.message : 'Failed to start AI analysis.',
            }
          : prev,
      );
    } finally {
      actionInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRetryNow = async () => {
    if (!job || job.jobId === 'demo_preview') return;
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setIsSubmitting(true);
    try {
      const updated = await retryJobNow(job.jobId);
      setJob(updated);
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stage: 'error',
              error: err instanceof Error ? err.message : 'Failed to resume processing.',
            }
          : prev,
      );
    } finally {
      actionInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRetryAllFailed = async () => {
    if (!job || job.jobId === 'demo_preview') return;
    if (actionInFlightRef.current || isBusy) return;
    actionInFlightRef.current = true;
    setIsSubmitting(true);
    try {
      const { job: updated } = await retryFailedTtsJob(job.jobId);
      setJob(updated);
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stage: 'error',
              error: err instanceof Error ? err.message : 'Failed to retry failed Khmer clips.',
            }
          : prev,
      );
    } finally {
      actionInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleUpdateModels = async (patch: Partial<ModelConfig>) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      setJob({
        ...job,
        modelConfig: sanitizeModelConfig(patch, job.modelConfig),
      });
      return;
    }
    try {
      const updated = await updateJobModels(job.jobId, patch);
      setJob(updated);
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              error: err instanceof Error ? err.message : 'Failed to update AI model selection.',
            }
          : prev,
      );
    }
  };

  useEffect(() => {
    return () => {
      if (preparedDownload?.blobUrl) {
        URL.revokeObjectURL(preparedDownload.blobUrl);
      }
    };
  }, [preparedDownload]);

  useEffect(() => {
    setMp4DownloadError(null);
    setPreparedDownload((prev) => {
      if (prev && prev.jobId !== job?.jobId) {
        URL.revokeObjectURL(prev.blobUrl);
        return null;
      }
      return prev;
    });
  }, [job?.jobId, job?.outputVideoUrl]);

  const handleDownloadClick = async () => {
    if (!job || isDownloadingMp4) return;
    setMp4DownloadError(null);

    // If this exact job MP4 Blob is already cached in memory, trigger native save synchronously
    if (preparedDownload && preparedDownload.jobId === job.jobId) {
      triggerAnchorDownload(preparedDownload.blobUrl, preparedDownload.filename);
      return;
    }

    setIsDownloadingMp4(true);
    setMp4DownloadPercent(0);
    try {
      if (job.jobId === 'demo_preview' && job.outputVideoUrl) {
        const filename = buildDubbedMp4Filename(job.metadata.filename);
        const { blobUrl, sizeBytes } = await downloadAssetViaAuthFetch(job.outputVideoUrl, filename);
        setPreparedDownload({ jobId: job.jobId, blobUrl, filename, sizeBytes });
        const nextSteps = setPipelineStepStatus(job.steps, 'download', 'completed');
        setJob((prev) =>
          prev
            ? {
                ...prev,
                downloadedAt: Date.now(),
                steps: nextSteps,
                progress: computeRealPipelineProgress(nextSteps),
              }
            : prev,
        );
        return;
      }

      const result = await prepareAndDownloadJobMp4({
        job,
        onProgress: ({ percent }) => setMp4DownloadPercent(percent),
      });
      if (result.prepared) {
        setPreparedDownload(result.prepared);
      }
      if (result.updatedJob) {
        setJob(result.updatedJob);
      } else {
        const nextSteps = setPipelineStepStatus(job.steps, 'download', 'completed');
        setJob((prev) =>
          prev
            ? {
                ...prev,
                downloadedAt: Date.now(),
                steps: nextSteps,
                progress: computeRealPipelineProgress(nextSteps),
              }
            : prev,
        );
      }
    } catch (err) {
      setMp4DownloadError(
        err instanceof Error ? err.message : 'Unable to download MP4 video. Please try again.',
      );
    } finally {
      setIsDownloadingMp4(false);
    }
  };

  const handleCancelProcessing = async () => {
    if (!job || job.jobId === 'demo_preview') return;
    try {
      const updated = await cancelJob(job.jobId);
      setJob(updated);
    } catch {
      // Ignore
    }
  };

  const handleRenderMp4 = async () => {
    if (!job || job.jobId === 'demo_preview') return;
    if (actionInFlightRef.current || isBusy) return;
    actionInFlightRef.current = true;
    setIsSubmitting(true);
    setJob((prev) =>
      prev
        ? {
            ...prev,
            stage: 'rendering',
            error: undefined,
            retryState: undefined,
            steps: setPipelineStepStatus(prev.steps, 'render', 'processing'),
            statusMessage: 'Mixing Khmer voice tracks and encoding final MP4...',
          }
        : prev,
    );
    try {
      const rendered = await renderFinalMp4(job.jobId);
      setJob(rendered);
      if (rendered.outputVideoUrl) {
        setPreviewSource('output');
      }
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              stage: 'error',
              error: err instanceof Error ? err.message : 'Video rendering failed.',
              statusMessage: 'Rendering failed.',
            }
          : prev,
      );
    } finally {
      actionInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleUpdateSegment = async (
    segId: string,
    updates: Partial<{
      startTime: number;
      endTime: number;
      speaker: string;
      gender: VoiceGender;
      voiceName: GeminiVoiceName;
      chineseText: string;
      khmerText: string;
      speed: number;
    }>,
  ) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      const updated = resolveTimelineConflicts(
        job.segments.map((s) => (s.id === segId ? { ...s, ...updates } : s)),
      );
      setJob({ ...job, segments: updated });
      return;
    }
    try {
      const res = await patchSegment(job.jobId, segId, updates);
      setJob((prev) => (prev ? { ...prev, segments: res.segments } : prev));
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              error: err instanceof Error ? err.message : 'Failed to update segment.',
            }
          : prev,
      );
    }
  };

  const handleRegenerateVoice = async (segId: string) => {
    if (!job || job.jobId === 'demo_preview') return;
    try {
      const res = await regenerateSegmentVoice(job.jobId, segId);
      if (res.job) {
        setJob(res.job);
      } else {
        setJob((prev) => (prev ? { ...prev, segments: res.segments } : prev));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Voice synthesis failed.';
      setJob((prev) =>
        prev
          ? {
              ...prev,
              segments: prev.segments.map((s) =>
                s.id === segId ? { ...s, audioStatus: 'error', errorMessage: message } : s,
              ),
            }
          : prev,
      );
    }
  };

  const handleDeleteSegment = async (segId: string) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      setJob({ ...job, segments: job.segments.filter((s) => s.id !== segId) });
      return;
    }
    try {
      const res = await removeSegment(job.jobId, segId);
      setJob((prev) => (prev ? { ...prev, segments: res.segments } : prev));
    } catch {
      // Ignore
    }
  };

  const handleAddSegment = async (payload: {
    startTime: number;
    endTime: number;
    speaker: string;
    gender: VoiceGender;
    voiceName: GeminiVoiceName;
    chineseText: string;
    khmerText: string;
  }) => {
    if (!job) return;
    if (job.jobId === 'demo_preview') {
      const created = {
        id: `demo-m-${Date.now()}`,
        ...payload,
        emotion: 'natural',
        speed: 1.0,
        audioStatus: 'pending' as const,
      };
      setJob({
        ...job,
        segments: resolveTimelineConflicts([...job.segments, created]),
      });
      return;
    }
    try {
      const res = await createManualSegment(job.jobId, payload);
      setJob((prev) => (prev ? { ...prev, segments: res.segments } : prev));
    } catch (err) {
      setJob((prev) =>
        prev
          ? {
              ...prev,
              error: err instanceof Error ? err.message : 'Failed to add segment.',
            }
          : prev,
      );
    }
  };

  const renderPage = () => {
    if (route === '/') {
      return <LandingPage onLaunchDemo={handleLaunchDemo} />;
    }
    if (route === '/login') {
      return <AuthPages mode="login" />;
    }
    if (route === '/register') {
      return <AuthPages mode="register" />;
    }

    // Allow interactive demo preview on studio routes even before sign-in
    const isDemoStudioView =
      job?.jobId === 'demo_preview' &&
      (route === '/translator' ||
        route === '/editor/translation' ||
        route === '/editor/subtitles' ||
        route === '/preview' ||
        route === '/export');

    if (loading && !isDemoStudioView) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-sky-400" aria-hidden="true" />
          <span>Initializing Dubbing Studio...</span>
        </div>
      );
    }

    if (!user && !isDemoStudioView) {
      return <AuthPages mode="login" />;
    }

    if (route === '/dashboard') {
      return (
        <DashboardPage
          onOpenJob={(selectedJob) => {
            setJob(selectedJob);
            setPreviewSource(selectedJob.outputVideoUrl ? 'output' : 'source');
            setCurrentTime(0);
          }}
        />
      );
    }

    if (route === '/history') {
      return (
        <HistoryPage
          onOpenJob={(selectedJob) => {
            setJob(selectedJob);
            setPreviewSource(selectedJob.outputVideoUrl ? 'output' : 'source');
            setCurrentTime(0);
          }}
        />
      );
    }

    if (route === '/storage') {
      return <StoragePage />;
    }

    if (route === '/settings') {
      return <SettingsPage />;
    }

    if (route === '/admin') {
      return <AdminDashboardPage />;
    }

    const studioSubRoute =
      route === '/upload' ||
      route === '/editor/translation' ||
      route === '/editor/subtitles' ||
      route === '/preview' ||
      route === '/export'
        ? route
        : '/translator';

    return (
      <TranslatorWorkspace
        activeSubRoute={studioSubRoute}
        job={job}
        currentTime={currentTime}
        onTimeUpdate={setCurrentTime}
        seekTarget={seekTarget}
        onSeekTo={handleSeekTo}
        previewSource={previewSource}
        onChangePreviewSource={setPreviewSource}
        isBusy={isBusy}
        isSubmitting={isSubmitting}
        onFileSelected={(file) => void handleFileSelected(file)}
        onImportUrl={(url) => void handleImportUrl(url)}
        onLoadSample={() => void handleLoadSample()}
        onPauseUpload={handlePauseUpload}
        onResumeUpload={handleResumeUpload}
        onRetryUpload={handleRetryUpload}
        onCancelUpload={handleCancelUpload}
        onCancelUrlImport={handleCancelUrlImport}
        isUploading={isUploading}
        isUploadPaused={isUploadPaused}
        uploadTransfer={uploadTransfer}
        hasResumableFile={Boolean(pendingUploadFile)}
        canResumeUpload={Boolean(pendingUploadFile && resumableUploadId)}
        maxUploadBytes={maxUploadBytes}
        isImportingUrl={isImportingUrl}
        urlImportProgress={urlImportProgress}
        isLoadingSample={isLoadingSample}
        uploadError={uploadError}
        lastAttemptedUrl={lastAttemptedUrl}
        onClearUploadError={() => {
          setUploadError(null);
          setLastAttemptedUrl(null);
        }}
        onResetToUpload={handleResetToUpload}
        onSelectMode={(mode) => void handleSelectMode(mode)}
        onToggleDualSubVoice={(val) => void handleToggleDualSubVoice(val)}
        onUpdateVolumes={(orig, khmer) => void handleUpdateVolumes(orig, khmer)}
        onStartAnalyze={(forceRestart) => void handleStartAnalyze(forceRestart)}
        onRetryNow={() => void handleRetryNow()}
        onRetryAllFailed={() => void handleRetryAllFailed()}
        onCancelProcessing={() => void handleCancelProcessing()}
        onRenderMp4={() => void handleRenderMp4()}
        onUpdateModels={(patch) => void handleUpdateModels(patch)}
        onDownloadClick={() => void handleDownloadClick()}
        isDownloadingMp4={isDownloadingMp4}
        mp4DownloadPercent={mp4DownloadPercent}
        preparedDownload={preparedDownload?.jobId === job?.jobId ? preparedDownload : null}
        mp4DownloadError={mp4DownloadError}
        onUpdateSegment={handleUpdateSegment}
        onRegenerateVoice={handleRegenerateVoice}
        onDeleteSegment={handleDeleteSegment}
        onAddSegment={handleAddSegment}
      />
    );
  };

  return (
    <div id="top" className="min-h-screen">
      <TopBar
        hasActiveJob={Boolean(job)}
        isBusy={isBusy || isUploading || isImportingUrl || isLoadingSample}
        onNewUpload={handleResetToUpload}
      />
      {renderPage()}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
