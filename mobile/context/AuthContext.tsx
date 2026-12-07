import React, { createContext, useContext, useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase, isSupabaseConfigured } from '@/services/supabase';
import i18n from '@/i18n';
import {
  authLoginApi,
  authRegisterApi,
  syncLanguagePreference,
} from '@/services/api';
import {
  ASSESSMENT_STORAGE_KEYS,
  clearAllUserTransientStorage,
} from '@/services/assessmentStorage';
import {
  generateSalt,
  hashPasswordLocal,
  verifyPasswordLocal,
} from '@/utils/crypto';

export type SupportedLanguage = 'en' | 'te' | 'hi';

export interface UserProfile {
  name: string;
  ageRange: string;
  state: string;
  district: string;
  educationLevel: string;
}

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role?: string;
}

export interface AuthContextType {
  user: AuthUser | null;
  profile: UserProfile | null;
  language: SupportedLanguage;
  isOnboarded: boolean;
  isDevMode: boolean;
  isAdmin: boolean;
  isLoading: boolean;
  setLanguage: (lang: SupportedLanguage) => Promise<void>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ error?: string }>;
  signIn: (email: string, password: string) => Promise<{ error?: string }>;
  resetPassword: (email: string) => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  updateProfile: (data: UserProfile) => Promise<void>;
  completeOnboarding: () => Promise<void>;
  resetOnboarding: () => Promise<void>;
}

const STORAGE_KEYS = {
  LANG: '@margdarshak_language',
  ONBOARDED: '@margdarshak_onboarded',
  PROFILE: '@margdarshak_user_profile',
  DEV_SESSION: '@margdarshak_dev_session',
  AUTH_TOKEN: '@margdarshak_auth_token',
  REGISTERED_USERS: '@margdarshak_registered_users',
};

interface LocalRegisteredUser {
  id: string;
  email: string;
  fullName: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

const SNAPSHOT_PREFIX = '@margdarshak_user_snapshot_';
const SNAPSHOT_KEYS = [
  STORAGE_KEYS.PROFILE,
  ASSESSMENT_STORAGE_KEYS.STUDENT_PROFILE_FULL,
  ASSESSMENT_STORAGE_KEYS.ASSESSMENT_COMPLETED,
  ASSESSMENT_STORAGE_KEYS.ASSESSMENT_DRAFT,
  ASSESSMENT_STORAGE_KEYS.LATEST_RECOMMENDATIONS,
  ASSESSMENT_STORAGE_KEYS.ACTIVE_CAREER_ID,
  ASSESSMENT_STORAGE_KEYS.USER_PROGRESS,
  ASSESSMENT_STORAGE_KEYS.SAVED_CAREERS,
  ASSESSMENT_STORAGE_KEYS.SAVED_RESOURCES,
];

async function getRegisteredUsersMap(): Promise<Record<string, LocalRegisteredUser>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.REGISTERED_USERS);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

async function saveLocalRegisteredUser(user: LocalRegisteredUser): Promise<void> {
  const map = await getRegisteredUsersMap();
  map[user.email.toLowerCase()] = user;
  await AsyncStorage.setItem(STORAGE_KEYS.REGISTERED_USERS, JSON.stringify(map));
}

async function saveUserSnapshot(userId?: string): Promise<void> {
  if (!userId) return;
  try {
    const entries: Record<string, string | null> = {};
    await Promise.all(
      SNAPSHOT_KEYS.map(async (key) => {
        entries[key] = await AsyncStorage.getItem(key);
      })
    );
    await AsyncStorage.setItem(`${SNAPSHOT_PREFIX}${userId}`, JSON.stringify(entries));
  } catch {
    // non-fatal
  }
}

async function restoreUserSnapshot(userId?: string): Promise<UserProfile | null> {
  if (!userId) return null;
  try {
    const raw = await AsyncStorage.getItem(`${SNAPSHOT_PREFIX}${userId}`);
    if (!raw) return null;
    const entries = JSON.parse(raw) as Record<string, string | null>;
    await Promise.all(
      Object.entries(entries).map(([k, v]) =>
        v !== null && v !== undefined ? AsyncStorage.setItem(k, v) : AsyncStorage.removeItem(k)
      )
    );
    const profRaw = entries[STORAGE_KEYS.PROFILE];
    return profRaw ? JSON.parse(profRaw) : null;
  } catch {
    return null;
  }
}

async function clearSessionKeys(currentUserId?: string): Promise<void> {
  await saveUserSnapshot(currentUserId);
  await clearAllUserTransientStorage();
  await Promise.all([
    AsyncStorage.removeItem(STORAGE_KEYS.PROFILE),
    AsyncStorage.removeItem(STORAGE_KEYS.DEV_SESSION),
    AsyncStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN),
  ]);
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [language, setLangState] = useState<SupportedLanguage>('en');
  const [isOnboarded, setIsOnboarded] = useState<boolean>(false);
  const [isAdmin, setIsAdminState] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Load persisted state on mount
  useEffect(() => {
    async function loadStorageData() {
      try {
        const [savedLang, savedOnboarded, savedProfile, savedDevSession] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEYS.LANG),
          AsyncStorage.getItem(STORAGE_KEYS.ONBOARDED),
          AsyncStorage.getItem(STORAGE_KEYS.PROFILE),
          AsyncStorage.getItem(STORAGE_KEYS.DEV_SESSION),
        ]);

        if (savedLang && (savedLang === 'en' || savedLang === 'te' || savedLang === 'hi')) {
          setLangState(savedLang as SupportedLanguage);
          await i18n.changeLanguage(savedLang);
        } else {
          await i18n.changeLanguage('en');
        }

        if (savedOnboarded === 'true') {
          setIsOnboarded(true);
        }

        if (savedProfile) {
          try {
            setProfile(JSON.parse(savedProfile));
          } catch {
            // ignore parse error
          }
        }

        // Initialize user from real Supabase or Dev Session
        if (isSupabaseConfigured && supabase) {
          const { data } = await supabase.auth.getSession();
          if (data?.session?.user) {
            const userEmail = data.session.user.email ?? '';
            const isUserAdmin = data.session.user.app_metadata?.role === 'admin';
            setUser({
              id: data.session.user.id,
              email: userEmail,
              fullName: data.session.user.user_metadata?.full_name ?? '',
              role: isUserAdmin ? 'admin' : 'authenticated',
            });
            setIsAdminState(isUserAdmin);
          }
        } else if (savedDevSession) {
          try {
            const parsedUser = JSON.parse(savedDevSession) as AuthUser;
            setUser({ ...parsedUser, role: 'authenticated' });
            setIsAdminState(false);
          } catch {
            // ignore parse error
          }
        }
      } catch (err) {
        console.error('Failed to load initial authentication state', err);
      } finally {
        setIsLoading(false);
      }
    }

    loadStorageData();

    // Listen to Supabase Auth state changes if available
    if (isSupabaseConfigured && supabase) {
      const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          const userEmail = session.user.email ?? '';
          const isUserAdmin = session.user.app_metadata?.role === 'admin';
          setUser({
            id: session.user.id,
            email: userEmail,
            fullName: session.user.user_metadata?.full_name ?? '',
            role: isUserAdmin ? 'admin' : 'authenticated',
          });
          setIsAdminState(isUserAdmin);
        } else {
          setUser(null);
          setIsAdminState(false);
        }
      });

      return () => {
        authListener.subscription.unsubscribe();
      };
    }
  }, []);

  const setLanguage = async (newLang: SupportedLanguage) => {
    setLangState(newLang);
    await AsyncStorage.setItem(STORAGE_KEYS.LANG, newLang);
    await i18n.changeLanguage(newLang);
    try {
      await syncLanguagePreference(newLang);
    } catch {
      // offline-safe
    }
  };

  const signUp = async (email: string, password: string, fullName: string) => {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = fullName.trim();
    if (!cleanEmail || !password || cleanName.length < 2) {
      return { error: 'Please provide your full name, valid email, and password (min 6 characters).' };
    }

    // Check backend API registration first (handles Supabase + Render/Express auth securely)
    const apiRes = await authRegisterApi({
      email: cleanEmail,
      password,
      full_name: cleanName,
      preferred_language: language,
    });

    if (apiRes.isAuthFailure) {
      return { error: apiRes.error || 'Registration failed. Please check your details.' };
    }

    if (apiRes.ok && apiRes.data?.user && apiRes.data?.token) {
      await clearSessionKeys(user?.id);
      const registeredUser: AuthUser = {
        id: apiRes.data.user.id,
        email: apiRes.data.user.email || cleanEmail,
        fullName: apiRes.data.user.full_name || cleanName,
        role: apiRes.data.user.role || 'authenticated',
      };
      // Also record password hash locally for offline logins
      const salt = generateSalt();
      await saveLocalRegisteredUser({
        id: registeredUser.id,
        email: cleanEmail,
        fullName: registeredUser.fullName,
        salt,
        passwordHash: hashPasswordLocal(password, salt),
        createdAt: new Date().toISOString(),
      });

      const initialProfile: UserProfile = {
        name: registeredUser.fullName,
        ageRange: '',
        state: apiRes.data.profile?.state || '',
        district: apiRes.data.profile?.district || '',
        educationLevel: apiRes.data.profile?.current_education_level || '',
      };

      await Promise.all([
        AsyncStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, apiRes.data.token),
        AsyncStorage.setItem(STORAGE_KEYS.DEV_SESSION, JSON.stringify(registeredUser)),
        AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(initialProfile)),
      ]);
      setUser(registeredUser);
      setProfile(initialProfile);
      setIsAdminState(false);
      return {};
    }

    // Supabase direct signup if backend unavailable and Supabase configured
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: { full_name: cleanName },
        },
      });
      if (error) {
        return { error: error.message };
      }
      if (data.user) {
        await clearSessionKeys(user?.id);
        const sbUser: AuthUser = {
          id: data.user.id,
          email: data.user.email ?? cleanEmail,
          fullName: cleanName,
          role: 'authenticated',
        };
        const initialProfile: UserProfile = {
          name: cleanName,
          ageRange: '',
          state: '',
          district: '',
          educationLevel: '',
        };
        await AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(initialProfile));
        setUser(sbUser);
        setProfile(initialProfile);
        setIsAdminState(false);
        return {};
      }
    }

    // Offline strict local registration fallback with salted SHA-256 hash
    const existingUsers = await getRegisteredUsersMap();
    if (existingUsers[cleanEmail]) {
      return { error: 'An account with this email already exists on this device. Please sign in.' };
    }

    await clearSessionKeys(user?.id);
    const localId = `user-${Date.now()}`;
    const salt = generateSalt();
    await saveLocalRegisteredUser({
      id: localId,
      email: cleanEmail,
      fullName: cleanName,
      salt,
      passwordHash: hashPasswordLocal(password, salt),
      createdAt: new Date().toISOString(),
    });

    const localUser: AuthUser = {
      id: localId,
      email: cleanEmail,
      fullName: cleanName,
      role: 'authenticated',
    };
    const initialProfile: UserProfile = {
      name: cleanName,
      ageRange: '',
      state: '',
      district: '',
      educationLevel: '',
    };

    await Promise.all([
      AsyncStorage.setItem(STORAGE_KEYS.DEV_SESSION, JSON.stringify(localUser)),
      AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(initialProfile)),
    ]);
    setUser(localUser);
    setProfile(initialProfile);
    setIsAdminState(false);
    return {};
  };

  const signIn = async (email: string, password: string) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      return { error: 'Please enter both your email address and password.' };
    }

    const existingUsers = await getRegisteredUsersMap();
    const localRegistered = existingUsers[cleanEmail];

    // 1. Authenticate against Backend API first
    const apiRes = await authLoginApi({ email: cleanEmail, password });
    if (apiRes.ok && apiRes.data?.user && apiRes.data?.token) {
      await clearSessionKeys(user?.id);
      const loggedIn: AuthUser = {
        id: apiRes.data.user.id,
        email: apiRes.data.user.email || cleanEmail,
        fullName: apiRes.data.user.full_name || '',
        role: apiRes.data.user.role || 'authenticated',
      };
      const isUserAdmin = loggedIn.role === 'admin';
      const restored = await restoreUserSnapshot(loggedIn.id);
      const resolvedProfile: UserProfile = restored || {
        name: loggedIn.fullName || apiRes.data.profile?.full_name || '',
        ageRange: '',
        state: apiRes.data.profile?.state || '',
        district: apiRes.data.profile?.district || '',
        educationLevel: apiRes.data.profile?.current_education_level || '',
      };

      await Promise.all([
        AsyncStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, apiRes.data.token),
        AsyncStorage.setItem(STORAGE_KEYS.DEV_SESSION, JSON.stringify(loggedIn)),
        AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(resolvedProfile)),
      ]);
      setUser(loggedIn);
      setProfile(resolvedProfile);
      setIsAdminState(isUserAdmin);
      return {};
    }

    // If backend rejected the credentials directly: only permit login if user previously registered purely offline on this device AND password hash matches
    if (apiRes.isAuthFailure) {
      if (localRegistered && verifyPasswordLocal(password, localRegistered.salt, localRegistered.passwordHash)) {
        await clearSessionKeys(user?.id);
        const offlineUser: AuthUser = {
          id: localRegistered.id,
          email: localRegistered.email,
          fullName: localRegistered.fullName,
          role: 'authenticated',
        };
        const restored = await restoreUserSnapshot(offlineUser.id);
        const resolvedProfile: UserProfile = restored || {
          name: offlineUser.fullName,
          ageRange: '',
          state: '',
          district: '',
          educationLevel: '',
        };
        await Promise.all([
          AsyncStorage.setItem(STORAGE_KEYS.DEV_SESSION, JSON.stringify(offlineUser)),
          AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(resolvedProfile)),
        ]);
        setUser(offlineUser);
        setProfile(resolvedProfile);
        setIsAdminState(false);
        return {};
      }
      return { error: apiRes.error || 'Invalid email or password. Please register first if you are a new user.' };
    }

    // 2. Direct Supabase fallback if configured
    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error) {
        return { error: error.message };
      }

      if (data.user) {
        await clearSessionKeys(user?.id);
        const isUserAdmin = data.user.app_metadata?.role === 'admin';
        const sbName = data.user.user_metadata?.full_name ?? '';
        const sbUser: AuthUser = {
          id: data.user.id,
          email: data.user.email ?? cleanEmail,
          fullName: sbName,
          role: isUserAdmin ? 'admin' : 'authenticated',
        };
        const restored = await restoreUserSnapshot(sbUser.id);
        const initialProf = restored || {
          name: sbName,
          ageRange: '',
          state: '',
          district: '',
          educationLevel: '',
        };
        await AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(initialProf));
        setUser(sbUser);
        setProfile(initialProf);
        setIsAdminState(isUserAdmin);
        return {};
      }
    }

    // 3. Offline strict credential check — NEVER accept unregistered or mismatched passwords
    if (!localRegistered) {
      return {
        error: 'No account found for this email. Please create an account using Sign Up first.',
      };
    }

    if (!verifyPasswordLocal(password, localRegistered.salt, localRegistered.passwordHash)) {
      return {
        error: 'Incorrect email or password. Please check your credentials and try again.',
      };
    }

    await clearSessionKeys(user?.id);
    const verifiedUser: AuthUser = {
      id: localRegistered.id,
      email: localRegistered.email,
      fullName: localRegistered.fullName,
      role: 'authenticated',
    };
    const restored = await restoreUserSnapshot(verifiedUser.id);
    const resolvedProfile: UserProfile = restored || {
      name: verifiedUser.fullName,
      ageRange: '',
      state: '',
      district: '',
      educationLevel: '',
    };

    await Promise.all([
      AsyncStorage.setItem(STORAGE_KEYS.DEV_SESSION, JSON.stringify(verifiedUser)),
      AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(resolvedProfile)),
    ]);
    setUser(verifiedUser);
    setProfile(resolvedProfile);
    setIsAdminState(false);
    return {};
  };

  const resetPassword = async (email: string) => {
    if (!isSupabaseConfigured || !supabase) {
      return { error: 'Password reset is unavailable in offline development mode.' };
    }

    const { error } = await supabase.auth.resetPasswordForEmail(email);
    return error ? { error: error.message } : {};
  };

  const signOut = async () => {
    if (isSupabaseConfigured && supabase) {
      try {
        await supabase.auth.signOut();
      } catch {}
    }
    await clearSessionKeys(user?.id);
    setUser(null);
    setProfile(null);
    setIsAdminState(false);
  };

  const updateProfile = async (data: UserProfile) => {
    setProfile(data);
    await AsyncStorage.setItem(STORAGE_KEYS.PROFILE, JSON.stringify(data));
    if (user?.id) {
      await saveUserSnapshot(user.id);
    }
  };

  const completeOnboarding = async () => {
    setIsOnboarded(true);
    await AsyncStorage.setItem(STORAGE_KEYS.ONBOARDED, 'true');
  };

  const resetOnboarding = async () => {
    await signOut();
    setIsOnboarded(false);
    setProfile(null);
    await AsyncStorage.removeItem(STORAGE_KEYS.ONBOARDED);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        language,
        isOnboarded,
        isDevMode: !isSupabaseConfigured,
        isAdmin,
        isLoading,
        setLanguage,
        signUp,
        signIn,
        resetPassword,
        signOut,
        updateProfile,
        completeOnboarding,
        resetOnboarding,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
