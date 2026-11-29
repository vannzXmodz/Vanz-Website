import {
  ArrowRight,
  Captions,
  CheckCircle2,
  Download,
  Film,
  Languages,
  Mic,
  Play,
  Sliders,
  Upload,
} from 'lucide-react';
import heroStudioImage from '../assets/images/hero_dubbing_studio_1795840678596.jpg';
import khmerVoiceImage from '../assets/images/khmer_voice_studio_1795840678827.jpg';
import { useAuth } from '../context/AuthContext';
import { getTranslations } from '../shared/i18n';

interface LandingPageProps {
  onLaunchDemo: () => void;
}

const TEN_PIPELINE_STAGES = [
  { en: '1. Video Upload', km: '១. ផ្ទុកឡើងវីដេអូ' },
  { en: '2. Audio Extraction', km: '២. ទាញយកសំឡេង' },
  { en: '3. Chinese ASR', km: '៣. បម្លែងសំឡេងចិន' },
  { en: '4. Khmer Translation', km: '៤. បកប្រែជាភាសាខ្មែរ' },
  { en: '5. Khmer AI Voice', km: '៥. សំឡេង AI ខ្មែរ' },
  { en: '6. Audio Sync', km: '៦. តម្រឹមពេលវេលាសំឡេង' },
  { en: '7. Subtitles (.SRT/.ASS)', km: '៧. អក្សររត់ខ្មែរ' },
  { en: '8. Render Final MP4', km: '៨. ផលិតវីដេអូ MP4' },
  { en: '9. Studio Preview', km: '៩. មើលវីដេអូជាមុន' },
  { en: '10. Cloud Export', km: '១០. ទាញយកឯកសារ' },
];

export function LandingPage({ onLaunchDemo }: LandingPageProps) {
  const { user, language, navigate } = useAuth();
  const t = getTranslations(language);

  const modes = [
    {
      code: 'Mode A',
      title: language === 'km' ? 'បញ្ចូលសំឡេងខ្មែរ (Khmer Dub)' : 'Khmer AI Voice Dubbing',
      description:
        language === 'km'
          ? 'ជំនួសសំឡេងនិយាយភាសាចិនដោយសំឡេងខ្មែរធម្មជាតិ ដោយរក្សាភ្លេងដើម។'
          : 'Replaces Mandarin speech with timed male & female Cambodian Khmer voices while ducking background audio.',
      icon: Mic,
    },
    {
      code: 'Mode B',
      title: language === 'km' ? 'អក្សររត់ភាសាខ្មែរ (Khmer Sub)' : 'Burned Khmer Subtitles',
      description:
        language === 'km'
          ? 'រក្សាសំឡេងដើម និងដាក់អក្សររត់ភាសាខ្មែរច្បាស់ស្អាតលើវីដេអូ។'
          : 'Keeps original Mandarin audio and renders crisp Noto Sans Khmer subtitles onto your video.',
      icon: Captions,
    },
    {
      code: 'Mode C',
      title: language === 'km' ? 'សំឡេងខ្មែរ + អក្សររត់ខ្មែរ' : 'Khmer Voice + Khmer Subtitles',
      description:
        language === 'km'
          ? 'បញ្ចូលសំឡេងខ្មែរជាមួយអក្សររត់ខ្មែរព្រមគ្នា ងាយស្រួលទស្សនា។'
          : 'Combines synchronized Cambodian Khmer voiceover with clean Khmer subtitles in one render.',
      icon: Film,
    },
    {
      code: 'Mode D',
      title: language === 'km' ? 'អក្សររត់ពីរភាសា (ចិន + ខ្មែរ)' : 'Dual Chinese + Khmer Subtitles',
      description:
        language === 'km'
          ? 'បង្ហាញអក្សររត់ចិន និងខ្មែរព្រមគ្នា ស័ក្តិសមសម្រាប់ការសិក្សា។'
          : 'Displays Chinese and Khmer subtitles together, with optional Khmer AI voiceover toggle.',
      icon: Languages,
    },
  ];

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
      {/* Hero Section */}
      <section className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <h1
            className={`text-3xl font-bold tracking-tight text-white [text-wrap:balance] sm:text-5xl sm:leading-[1.12] ${
              language === 'km' ? 'font-khmer' : ''
            }`}
          >
            {t.heroTitle}
          </h1>
          <p
            className={`mt-5 max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base ${
              language === 'km' ? 'font-khmer' : ''
            }`}
          >
            {t.heroSubtitle}
          </p>

          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={() => navigate(user ? '/upload' : '/register')}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-transform active:scale-[0.99]"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{user ? t.ctaOpenStudio : t.heroPrimaryCta}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onLaunchDemo}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-violet-400/35 bg-white/[0.04] px-5 py-3 text-sm font-semibold text-slate-100 transition-colors hover:bg-white/[0.09]"
            >
              <Play className="h-4 w-4 text-sky-300" aria-hidden="true" />
              <span>{t.heroSecondaryCta}</span>
            </button>
          </div>

          <dl className="mt-8 grid grid-cols-3 gap-3 border-t border-white/[0.08] pt-6 sm:gap-4">
            <div>
              <dt className="text-[11px] text-slate-400 sm:text-xs">
                {language === 'km' ? 'ទំហំវីដេអូអតិបរមា' : 'Max Upload'}
              </dt>
              <dd className="font-mono-tabular mt-1 text-base font-semibold text-white sm:text-lg">
                500 MB
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-400 sm:text-xs">
                {language === 'km' ? 'ទម្រង់វីដេអូ' : 'Formats'}
              </dt>
              <dd className="font-mono-tabular mt-1 text-sm font-semibold text-white sm:text-lg">
                MP4 · MOV
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-400 sm:text-xs">
                {language === 'km' ? 'នាំចេញឯកសារ' : 'Exports'}
              </dt>
              <dd className="font-mono-tabular mt-1 text-sm font-semibold text-white sm:text-lg">
                MP4 · SRT
              </dd>
            </div>
          </dl>
        </div>

        {/* Hero Editorial Studio Visual */}
        <div className="lg:col-span-6">
          <div className="glass-surface-elevated overflow-hidden rounded-3xl p-3 shadow-2xl shadow-violet-950/50">
            <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0b0816] aspect-video">
              <img
                src={heroStudioImage}
                alt="Chinese Video Khmer AI Dubbing Studio workspace preview"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#06060b]/95 via-[#06060b]/60 to-transparent px-4 pb-3.5 pt-10 sm:px-5 sm:pb-4">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-200 sm:text-xs">
                  <span className="font-khmer truncate font-medium">
                    ភាសាចិន → ភាសាខ្មែរ · សំឡេង AI ធម្មជាតិ
                  </span>
                  <span className="font-mono-tabular shrink-0 text-sky-300">km-KH · MP4</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Four Dubbing Modes */}
      <section id="landing-modes" className="mt-20">
        <div className="max-w-2xl">
          <h2
            className={`text-2xl font-bold tracking-tight text-white sm:text-3xl ${
              language === 'km' ? 'font-khmer' : ''
            }`}
          >
            {t.modesTitle}
          </h2>
          <p className="mt-2 text-sm text-slate-300">{t.modesSubtitle}</p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {modes.map((m) => {
            const Icon = m.icon;
            return (
              <article
                key={m.code}
                className="glass-surface flex flex-col rounded-2xl p-5 transition-colors hover:border-violet-400/35"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500/25 to-sky-500/20 text-sky-300">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="font-mono-tabular text-xs font-medium text-violet-300">
                    {m.code}
                  </span>
                </div>
                <h3
                  className={`mt-4 text-base font-semibold text-white ${
                    language === 'km' ? 'font-khmer' : ''
                  }`}
                >
                  {m.title}
                </h3>
                <p
                  className={`mt-2 text-xs leading-relaxed text-slate-300 ${
                    language === 'km' ? 'font-khmer' : ''
                  }`}
                >
                  {m.description}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      {/* 10-Stage AI & FFmpeg Pipeline */}
      <section id="landing-workflow" className="mt-20">
        <div className="glass-surface-elevated grid grid-cols-1 items-center gap-8 rounded-3xl p-6 sm:p-8 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="overflow-hidden rounded-2xl border border-white/10 bg-black/40 aspect-[4/3]">
              <img
                src={khmerVoiceImage}
                alt="Cambodian Khmer neural voice synthesis and FFmpeg mixing console"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
          </div>

          <div className="lg:col-span-7">
            <h2
              className={`text-2xl font-bold tracking-tight text-white sm:text-3xl ${
                language === 'km' ? 'font-khmer' : ''
              }`}
            >
              {t.pipelineTitle}
            </h2>
            <p className="mt-2 text-sm text-slate-300">{t.pipelineSubtitle}</p>

            <ol className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {TEN_PIPELINE_STAGES.map((stage) => (
                <li
                  key={stage.en}
                  className="flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-black/30 px-3.5 py-2.5 text-xs font-medium text-slate-200"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
                  <span className={language === 'km' ? 'font-khmer' : ''}>
                    {language === 'km' ? stage.km : stage.en}
                  </span>
                </li>
              ))}
            </ol>

            <div className="mt-6 flex flex-wrap items-center gap-3 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Sliders className="h-3.5 w-3.5 text-violet-300" aria-hidden="true" />
                <span>2 MB Resumable Chunked Upload</span>
              </span>
              <span className="text-slate-600">·</span>
              <span className="inline-flex items-center gap-1.5">
                <Download className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                <span>MP4, SRT &amp; ASS Export</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="mt-20 flex flex-col items-start justify-between gap-4 border-t border-white/[0.08] pt-8 text-xs text-slate-400 sm:flex-row sm:items-center">
        <div>
          <span className="font-semibold text-slate-200">{t.brandName}</span>
          <span className="ml-2">· Cambodian Khmer AI Video Localization Studio</span>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="hover:text-sky-300"
          >
            {t.ctaSignIn}
          </button>
          <button
            type="button"
            onClick={() => navigate('/register')}
            className="hover:text-sky-300"
          >
            Register
          </button>
          <button
            type="button"
            onClick={onLaunchDemo}
            className="hover:text-sky-300"
          >
            Interactive Studio Demo
          </button>
        </div>
      </footer>
    </main>
  );
}
