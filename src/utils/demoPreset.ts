import { createInitialPipelineSteps, DEFAULT_MODEL_CONFIG, setPipelineStepStatus } from '../shared/pipelineUtils';
import type { DubbingJob } from '../shared/types';

export function createDemoJobPreset(): DubbingJob {
  const waveform = Array.from({ length: 120 }, (_, i) => {
    const wave = Math.abs(Math.sin(i * 0.27) * 0.65 + Math.cos(i * 0.13) * 0.25);
    return Number(Math.max(0.12, Math.min(0.98, wave)).toFixed(2));
  });

  let steps = createInitialPipelineSteps(true);
  steps = setPipelineStepStatus(steps, 'extract_audio', 'completed');
  steps = setPipelineStepStatus(steps, 'transcribe', 'completed', 'gemini-3.5-transcribe');
  steps = setPipelineStepStatus(steps, 'translate', 'completed', 'gemini-4-hydrogen');
  steps = setPipelineStepStatus(steps, 'tts', 'completed', '4/4 voices');
  steps = setPipelineStepStatus(steps, 'sync_audio', 'completed');

  return {
    jobId: 'demo_preview',
    stage: 'ready',
    progress: 85,
    statusMessage: 'Ready! 4 synchronized Khmer voice segments prepared.',
    steps,
    modelConfig: { ...DEFAULT_MODEL_CONFIG },
    activeModel: DEFAULT_MODEL_CONFIG.analysisPrimary,
    videoUrl: '/assets/aistudio/6358177821249863166_83701c3e.mp4',
    metadata: {
      filename: 'chinese_drama_sample.mp4',
      duration: 119.18,
      width: 1024,
      height: 576,
      fps: 30,
      hasAudio: true,
      sizeBytes: 14500000,
    },
    waveform,
    dubbingMode: 'khmer_dub_sub',
    originalVolume: 0.15,
    khmerVolume: 1.0,
    dualSubUseKhmerVoice: true,
    segments: [
      {
        id: 'demo-1',
        startTime: 9.2,
        endTime: 13.8,
        speaker: 'Qin He',
        gender: 'male',
        voiceName: 'Charon',
        emotion: 'shocked',
        chineseText: '不是吧，我上一秒还在打游戏，怎么就穿越成大黎朝的流民了？',
        khmerText: 'មិនអាចទៅរួចទេ មួយវិនាទីមុនខ្ញុំកំពុងលេងហ្គេម ម៉េចក៏ឆ្លងភពមកក្លាយជាជនភៀសខ្លួនបែបនេះ?',
        speed: 1.0,
        audioStatus: 'ready',
        audioDuration: 4.1,
        appliedTempo: 1.08,
        ttsProvider: 'Edge Neural Khmer (km-KH · Native Male/Female)',
        ttsVoiceId: 'km-KH-PisethNeural',
      },
      {
        id: 'demo-2',
        startTime: 18.8,
        endTime: 22.1,
        speaker: 'Guard Captain',
        gender: 'male',
        voiceName: 'Fenrir',
        emotion: 'stern',
        chineseText: '九号焚尸房空缺，尽快补录！',
        khmerText: 'បន្ទប់ដុតសពលេខ៩ នៅទំនេរ រួសរាន់បំពេញបន្ថែមភ្លាម!',
        speed: 1.0,
        audioStatus: 'ready',
        audioDuration: 2.8,
        appliedTempo: 1.0,
        ttsProvider: 'Edge Neural Khmer (km-KH · Native Male/Female)',
        ttsVoiceId: 'km-KH-PisethNeural',
      },
      {
        id: 'demo-3',
        startTime: 22.3,
        endTime: 25.0,
        speaker: 'Prisoner',
        gender: 'male',
        voiceName: 'Puck',
        emotion: 'terrified',
        chineseText: '我不去！我不想被尸体咬死！',
        khmerText: 'ខ្ញុំមិនទៅទេ! ខ្ញុំមិនចង់ត្រូវខ្មោចខាំស្លាប់ឡើយ!',
        speed: 1.05,
        audioStatus: 'ready',
        audioDuration: 2.5,
        appliedTempo: 1.05,
        ttsProvider: 'Edge Neural Khmer (km-KH · Native Male/Female)',
        ttsVoiceId: 'km-KH-PisethNeural',
      },
      {
        id: 'demo-4',
        startTime: 79.4,
        endTime: 83.2,
        speaker: 'System AI',
        gender: 'female',
        voiceName: 'Kore',
        emotion: 'robotic',
        chineseText: '检测到宿主濒临死境，焚尸天赋系统激活！',
        khmerText: 'រកឃើញម្ចាស់ខ្លួនកំពុងប្រឈមនឹងសេចក្តីស្លាប់ ប្រព័ន្ធទេពកោសល្យដុតសពត្រូវបានបើកដំណើរការ!',
        speed: 1.0,
        audioStatus: 'ready',
        audioDuration: 3.5,
        appliedTempo: 1.04,
        ttsProvider: 'Edge Neural Khmer (km-KH · Native Male/Female)',
        ttsVoiceId: 'km-KH-SreymomNeural',
      },
    ],
  };
}
