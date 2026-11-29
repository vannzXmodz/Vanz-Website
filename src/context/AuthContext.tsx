import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { normalizeRoutePath } from '../shared/i18n';
import type {
  AppLanguage,
  AppRoutePath,
  DubbingMode,
  PlatformSettings,
  UserProfileRecord,
} from '../shared/types';
import {
  auth,
  googleAuthProvider,
  PRIMARY_ADMIN_EMAIL,
} from '../lib/firebase';
import {
  ensureUserProfileInFirestore,
  updateUserProfilePreferences,
} from '../lib/firestoreSync';
import { apiUrl, syncAuthSession } from '../utils/apiClient';

const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  enabledModes: ['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'],
  maxUploadSizeMb: 500,
  defaultAnalysisModel: 'gemini-3.5-flash',
  defaultTtsProvider: 'edge-km-neural',
  updatedAt: Date.now(),
};

interface AuthContextValue {
  user: User | null;
  profile: UserProfileRecord | null;
  loading: boolean;
  isAdmin: boolean;
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  route: AppRoutePath;
  navigate: (to: AppRoutePath) => void;
  platformSettings: PlatformSettings;
  refreshPlatformSettings: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (params: {
    displayName: string;
    email: string;
    password: string;
    language: AppLanguage;
  }) => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  signOutUser: () => Promise<void>;
  updatePreferences: (patch: Partial<{
    displayName: string;
    preferredLanguage: AppLanguage;
    defaultMode: DubbingMode;
  }>) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseAuthError(err: unknown): string {
  const code = typeof (err as { code?: string }).code === 'string'
    ? (err as { code: string }).code
    : '';

  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `Sign-in is not yet authorized for "${host}". Refresh the page or add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Google sign-in popup was closed before finishing.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Popup was blocked by the browser. Please allow popups for this site and try again.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Email/Password sign-in is not enabled yet in Firebase Console. Please use Continue with Google or enable Email/Password Authentication.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Invalid email address or password.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'An account with this email already exists. Please sign in instead.';
  }
  if (code === 'auth/weak-password') {
    return 'Password must be at least 6 characters long.';
  }
  if (code === 'auth/invalid-email') {
    return 'Please enter a valid email address.';
  }
  return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [language, setLanguageState] = useState<AppLanguage>('en');
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(DEFAULT_PLATFORM_SETTINGS);
  const [route, setRoute] = useState<AppRoutePath>(() => {
    if (typeof window === 'undefined') return '/';
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1' && window.location.pathname === '/') {
      return '/translator';
    }
    return normalizeRoutePath(window.location.pathname);
  });

  const navigate = useCallback((to: AppRoutePath) => {
    setRoute(to);
    if (typeof window !== 'undefined' && window.location.pathname !== to) {
      window.history.pushState({}, '', to);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizeRoutePath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshPlatformSettings = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/platform/config'));
      if (res.ok) {
        const data = (await res.json()) as PlatformSettings;
        if (Array.isArray(data.enabledModes) && data.enabledModes.length > 0) {
          setPlatformSettings(data);
        }
      }
    } catch {
      // Keep default platform config when offline
    }
  }, []);

  useEffect(() => {
    void refreshPlatformSettings();
  }, [refreshPlatformSettings]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      if (!nextUser) {
        setProfile(null);
        setLoading(false);
        return;
      }
      const providerId = nextUser.providerData[0]?.providerId || 'google.com';
      let resolvedProfile: UserProfileRecord;
      try {
        resolvedProfile = await ensureUserProfileInFirestore(nextUser);
        setProfile(resolvedProfile);
        setLanguageState(resolvedProfile.preferredLanguage);
      } catch {
        const email = (nextUser.email || '').toLowerCase();
        resolvedProfile = {
          uid: nextUser.uid,
          email,
          displayName: nextUser.displayName || email.split('@')[0] || 'Creator',
          preferredLanguage: 'en',
          defaultMode: 'khmer_dub_sub',
          storageUsedBytes: 0,
          totalProjects: 0,
          isAdmin: email === PRIMARY_ADMIN_EMAIL,
        };
        setProfile(resolvedProfile);
      } finally {
        setLoading(false);
      }
      void syncAuthSession({
        displayName: resolvedProfile.displayName,
        preferredLanguage: resolvedProfile.preferredLanguage,
        defaultMode: resolvedProfile.defaultMode,
        provider: providerId,
      }).catch(() => {});
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!loading && user && (route === '/login' || route === '/register')) {
      navigate('/dashboard');
    }
  }, [loading, user, route, navigate]);

  const setLanguage = useCallback(
    (lang: AppLanguage) => {
      setLanguageState(lang);
      if (user) {
        setProfile((prev) => (prev ? { ...prev, preferredLanguage: lang } : prev));
        void updateUserProfilePreferences(user.uid, { preferredLanguage: lang }).catch(() => {});
        void syncAuthSession({
          preferredLanguage: lang,
          provider: user.providerData[0]?.providerId || 'google.com',
        }).catch(() => {});
      }
    },
    [user],
  );

  const signInWithGoogle = useCallback(async () => {
    try {
      const result = await signInWithPopup(auth, googleAuthProvider);
      const loaded = await ensureUserProfileInFirestore(result.user, {
        preferredLanguage: language,
      });
      setProfile(loaded);
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, [language]);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    try {
      const result = await signInWithEmailAndPassword(auth, email.trim(), password);
      const loaded = await ensureUserProfileInFirestore(result.user);
      setProfile(loaded);
    } catch (err) {
      throw new Error(mapFirebaseAuthError(err));
    }
  }, []);

  const registerWithEmail = useCallback(
    async ({
      displayName,
      email,
      password,
      language: regLang,
    }: {
      displayName: string;
      email: string;
      password: string;
      language: AppLanguage;
    }) => {
      try {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
        await sendEmailVerification(cred.user).catch(() => {});
        const loaded = await ensureUserProfileInFirestore(cred.user, {
          displayName: displayName.trim(),
          preferredLanguage: regLang,
        });
        setLanguageState(regLang);
        setProfile(loaded);
      } catch (err) {
        throw new Error(mapFirebaseAuthError(err));
      }
    },
    [],
  );

  const resendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) return;
    await sendEmailVerification(auth.currentUser);
  }, []);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
    setProfile(null);
    navigate('/');
  }, [navigate]);

  const updatePreferences = useCallback(
    async (
      patch: Partial<{
        displayName: string;
        preferredLanguage: AppLanguage;
        defaultMode: DubbingMode;
      }>,
    ) => {
      if (!user) return;
      if (patch.preferredLanguage) {
        setLanguageState(patch.preferredLanguage);
      }
      if (patch.displayName) {
        await updateProfile(user, { displayName: patch.displayName }).catch(() => {});
      }
      setProfile((prev) => (prev ? { ...prev, ...patch } : prev));
      await updateUserProfilePreferences(user.uid, patch);
      void syncAuthSession({
        ...patch,
        provider: user.providerData[0]?.providerId || 'google.com',
      }).catch(() => {});
    },
    [user],
  );

  const isAdmin = Boolean(
    user &&
      (user.email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL &&
      user.emailVerified,
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        isAdmin,
        language,
        setLanguage,
        route,
        navigate,
        platformSettings,
        refreshPlatformSettings,
        signInWithGoogle,
        signInWithEmail,
        registerWithEmail,
        resendVerificationEmail,
        signOutUser,
        updatePreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
