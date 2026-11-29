import type { AppLanguage, AppRoutePath, DubbingMode } from './types';

export const APP_ROUTES: Array<{
  path: AppRoutePath;
  requiresAuth: boolean;
  requiresAdmin?: boolean;
  titleEn: string;
  titleKm: string;
}> = [
  { path: '/', requiresAuth: false, titleEn: 'Home', titleKm: 'ទំព័រដើម' },
  { path: '/login', requiresAuth: false, titleEn: 'Sign In', titleKm: 'ចូលគណនី' },
  { path: '/register', requiresAuth: false, titleEn: 'Register', titleKm: 'ចុះឈ្មោះ' },
  { path: '/dashboard', requiresAuth: true, titleEn: 'Dashboard', titleKm: 'ផ្ទាំងគ្រប់គ្រង' },
  { path: '/translator', requiresAuth: true, titleEn: 'AI Video Translator', titleKm: 'បកប្រែវីដេអូ AI' },
  { path: '/upload', requiresAuth: true, titleEn: 'Video Upload', titleKm: 'ផ្ទុកឡើងវីដេអូ' },
  { path: '/editor/translation', requiresAuth: true, titleEn: 'Translation Editor', titleKm: 'កែសម្រួលការបកប្រែ' },
  { path: '/editor/subtitles', requiresAuth: true, titleEn: 'Subtitle Editor', titleKm: 'កែសម្រួលអក្សររត់' },
  { path: '/preview', requiresAuth: true, titleEn: 'Video Preview', titleKm: 'មើលវីដេអូជាមុន' },
  { path: '/export', requiresAuth: true, titleEn: 'Export & Download', titleKm: 'នាំចេញ និងទាញយក' },
  { path: '/history', requiresAuth: true, titleEn: 'Translation History', titleKm: 'ប្រវត្តិការបកប្រែ' },
  { path: '/storage', requiresAuth: true, titleEn: 'Cloud Storage', titleKm: 'កន្លែងផ្ទុកលើពពក' },
  { path: '/settings', requiresAuth: true, titleEn: 'Account Settings', titleKm: 'ការកំណត់គណនី' },
  { path: '/admin', requiresAuth: true, requiresAdmin: true, titleEn: 'Admin Console', titleKm: 'ផ្ទាំងអ្នកគ្រប់គ្រង' },
];

export function isValidAppRoute(pathname: string): pathname is AppRoutePath {
  return APP_ROUTES.some((r) => r.path === pathname);
}

export function normalizeRoutePath(pathname: string): AppRoutePath {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return isValidAppRoute(clean) ? clean : '/';
}

export interface TranslationStrings {
  brandName: string;
  navFeatures: string;
  navModes: string;
  navDashboard: string;
  navTranslator: string;
  navHistory: string;
  navStorage: string;
  navSettings: string;
  navAdmin: string;
  ctaSignIn: string;
  ctaGetStarted: string;
  ctaOpenStudio: string;
  heroTitle: string;
  heroSubtitle: string;
  heroPrimaryCta: string;
  heroSecondaryCta: string;
  modesTitle: string;
  modesSubtitle: string;
  pipelineTitle: string;
  pipelineSubtitle: string;
  authLoginTitle: string;
  authLoginSubtitle: string;
  authRegisterTitle: string;
  authRegisterSubtitle: string;
  authGoogleBtn: string;
  authEmailLabel: string;
  authPasswordLabel: string;
  authNameLabel: string;
  dashboardWelcome: string;
  dashboardTotalProjects: string;
  dashboardCompletedVideos: string;
  dashboardStorageUsed: string;
  dashboardNewProject: string;
  uploadHeadline: string;
  historyHeadline: string;
  storageHeadline: string;
  settingsHeadline: string;
  adminHeadline: string;
  languageLabel: string;
}

const EN_STRINGS: TranslationStrings = {
  brandName: 'Chinese Video Khmer AI Dubbing',
  navFeatures: 'Workflow',
  navModes: 'Modes',
  navDashboard: 'Dashboard',
  navTranslator: 'Translator',
  navHistory: 'History',
  navStorage: 'Storage',
  navSettings: 'Settings',
  navAdmin: 'Admin',
  ctaSignIn: 'Sign In',
  ctaGetStarted: 'Start Dubbing',
  ctaOpenStudio: 'Open Studio',
  heroTitle: 'Translate & Dub Chinese Videos into Natural Cambodian Khmer',
  heroSubtitle:
    'Upload Mandarin dramas, tutorials, or reels up to 500 MB. Extract dialogue, translate into natural Khmer, synthesize male and female Cambodian voices, burn clean Khmer subtitles, and export a synced MP4.',
  heroPrimaryCta: 'Start Translating Free',
  heroSecondaryCta: 'Try Sample Video',
  modesTitle: 'Four Studio Dubbing & Subtitle Modes',
  modesSubtitle: 'Switch output modes anytime before rendering your final MP4.',
  pipelineTitle: 'End-to-End 10-Stage AI & FFmpeg Pipeline',
  pipelineSubtitle: 'Every stage runs on persistent backend workers with automatic retry and resume.',
  authLoginTitle: 'Sign in to your Dubbing Studio',
  authLoginSubtitle: 'Access your private video projects, Khmer voiceovers, and cloud exports.',
  authRegisterTitle: 'Create your creator account',
  authRegisterSubtitle: 'Save translation history, subtitle timelines, and rendered MP4 files securely.',
  authGoogleBtn: 'Continue with Google',
  authEmailLabel: 'Email address',
  authPasswordLabel: 'Password',
  authNameLabel: 'Full name',
  dashboardWelcome: 'Creator Workspace',
  dashboardTotalProjects: 'Total Projects',
  dashboardCompletedVideos: 'Rendered MP4s',
  dashboardStorageUsed: 'Storage Used',
  dashboardNewProject: 'New Video Upload',
  uploadHeadline: 'Upload Chinese Video or Import Link',
  historyHeadline: 'Translation History & Saved Projects',
  storageHeadline: 'Cloudflare R2 & Workspace Storage',
  settingsHeadline: 'Account & Studio Preferences',
  adminHeadline: 'Platform Administration',
  languageLabel: 'ភាសាខ្មែរ',
};

const KM_STRINGS: TranslationStrings = {
  brandName: 'Chinese Video Khmer AI Dubbing',
  navFeatures: 'ដំណើរការ',
  navModes: 'ទម្រង់បកប្រែ',
  navDashboard: 'ផ្ទាំងគ្រប់គ្រង',
  navTranslator: 'ស្ទូឌីយោ AI',
  navHistory: 'ប្រវត្តិ',
  navStorage: 'កន្លែងផ្ទុក',
  navSettings: 'ការកំណត់',
  navAdmin: 'អ្នកគ្រប់គ្រង',
  ctaSignIn: 'ចូលគណនី',
  ctaGetStarted: 'ចាប់ផ្តើមបញ្ចូលសំឡេង',
  ctaOpenStudio: 'បើកស្ទូឌីយោ',
  heroTitle: 'បកប្រែ និងបញ្ចូលសំឡេងវីដេអូចិនជាភាសាខ្មែរដ៏ធម្មជាតិ',
  heroSubtitle:
    'ផ្ទុកឡើងវីដេអូភាសាចិនរហូតដល់ 500 MB។ AI បម្លែងសំឡេងចិនទៅជាអក្សរ បកប្រែជាភាសាខ្មែរ បង្កើតសំឡេងបុរស-ស្ត្រី និងបង្កើតវីដេអូ MP4 ដោយរក្សាតន្ត្រីដើម។',
  heroPrimaryCta: 'ចាប់ផ្តើមបកប្រែឥឡូវ',
  heroSecondaryCta: 'សាកល្បងវីដេអូគំរូ',
  modesTitle: 'ទម្រង់បញ្ចូលសំឡេង និងអក្សររត់ទាំង ៤',
  modesSubtitle: 'ប្តូរទម្រង់លទ្ធផលបានគ្រប់ពេលមុនពេលផលិតវីដេអូ MP4 ចុងក្រោយ។',
  pipelineTitle: 'ប្រព័ន្ធ AI និង FFmpeg ទាំង ១០ ដំណាក់កាល',
  pipelineSubtitle: 'ដំណើរការលើ Backend Worker ពិតប្រាកដ ជាមួយការរក្សាទុក និងបន្តការងារឡើងវិញ។',
  authLoginTitle: 'ចូលទៅកាន់ស្ទូឌីយោបញ្ចូលសំឡេង',
  authLoginSubtitle: 'គ្រប់គ្រងគម្រោងវីដេអូ អក្សររត់ និងឯកសារ MP4 ឯកជនរបស់អ្នក។',
  authRegisterTitle: 'បង្កើតគណនីថ្មី',
  authRegisterSubtitle: 'រក្សាទុកប្រវត្តិការបកប្រែ និងឯកសារវីដេអូដោយសុវត្ថិភាព។',
  authGoogleBtn: 'បន្តជាមួយ Google',
  authEmailLabel: 'អាសយដ្ឋានអ៊ីមែល',
  authPasswordLabel: 'ពាក្យសម្ងាត់',
  authNameLabel: 'ឈ្មោះពេញ',
  dashboardWelcome: 'កន្លែងធ្វើការអ្នកបង្កើត',
  dashboardTotalProjects: 'គម្រោងសរុប',
  dashboardCompletedVideos: 'វីដេអូ MP4 បានផលិត',
  dashboardStorageUsed: 'ទំហំផ្ទុកប្រើប្រាស់',
  dashboardNewProject: 'ផ្ទុកឡើងវីដេអូថ្មី',
  uploadHeadline: 'ផ្ទុកឡើងវីដេអូចិន ឬនាំចូលតាមតំណ',
  historyHeadline: 'ប្រវត្តិការបកប្រែ និងគម្រោងដែលបានរក្សាទុក',
  storageHeadline: 'កន្លែងផ្ទុក Cloudflare R2 និងឯកសារ',
  settingsHeadline: 'ការកំណត់គណនី និងស្ទូឌីយោ',
  adminHeadline: 'ផ្ទាំងគ្រប់គ្រងប្រព័ន្ធ',
  languageLabel: 'English',
};

export function getTranslations(lang: AppLanguage): TranslationStrings {
  return lang === 'km' ? KM_STRINGS : EN_STRINGS;
}

export const MODE_LABELS: Record<DubbingMode, { en: string; km: string }> = {
  khmer_dub: {
    en: 'Mode A · Khmer Voice Dubbing',
    km: 'ទម្រង់ A · បញ្ចូលសំឡេងខ្មែរ',
  },
  khmer_sub: {
    en: 'Mode B · Khmer Subtitles',
    km: 'ទម្រង់ B · អក្សររត់ភាសាខ្មែរ',
  },
  khmer_dub_sub: {
    en: 'Mode C · Khmer Voice + Subtitles',
    km: 'ទម្រង់ C · សំឡេងខ្មែរ + អក្សររត់',
  },
  dual_sub: {
    en: 'Mode D · Chinese + Khmer Dual Subtitles',
    km: 'ទម្រង់ D · អក្សររត់ចិន + ខ្មែរ',
  },
};
