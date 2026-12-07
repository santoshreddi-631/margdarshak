import { Platform } from 'react-native';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase, isSupabaseConfigured } from './supabase';
import {
  getFallbackCareerByIdFromCatalog,
  getFallbackCareersFromCatalog,
  getFallbackCategoriesFromCatalog,
  getFallbackOpportunitiesFromCatalog,
  getFallbackPortalsFromCatalog,
  getFallbackRoadmapFromCatalog,
  generateLocalRecommendations,
} from './localRecommendationEngine';
import { FALLBACK_CAREERS_RAW, FALLBACK_ROADMAPS_RAW } from '@/constants/fallbackCatalog';
import { ASSESSMENT_STORAGE_KEYS } from './assessmentStorage';

const PRODUCTION_BACKEND_URL = 'https://margdarshak-1-0cnx.onrender.com/api/v1';

// Dynamically resolve backend host:
// 1. Explicit EXPO_PUBLIC_API_URL / EXPO_PUBLIC_BACKEND_URL if configured
// 2. Local web dev host (localhost/127.0.0.1 -> :5000) or production Render URL for cloud web hosts (Vercel)
// 3. Metro hostUri IP (enables seamless physical Android phone testing over Wi-Fi)
// 4. Fallback to production Render API on native builds
const getBackendBaseUrl = (): string => {
  const customUrl = process.env.EXPO_PUBLIC_API_URL || process.env.EXPO_PUBLIC_BACKEND_URL;
  if (customUrl) {
    return customUrl.endsWith('/api/v1') ? customUrl : `${customUrl.replace(/\/$/, '')}/api/v1`;
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return `http://${host}:5000/api/v1`;
    }
    return PRODUCTION_BACKEND_URL;
  }
  const hostUri = Constants.expoConfig?.hostUri;
  if (hostUri) {
    const ip = hostUri.split(':')[0];
    return `http://${ip}:5000/api/v1`;
  }
  return PRODUCTION_BACKEND_URL;
};

export const API_BASE_URL = getBackendBaseUrl();

let lastApiStatus: { usingFallback: boolean; reason: string | null } = {
  usingFallback: false,
  reason: null,
};

export function getLastApiStatus(): { usingFallback: boolean; reason: string | null } {
  return { ...lastApiStatus };
}

function markRemoteOk() {
  lastApiStatus = { usingFallback: false, reason: null };
}

function markFallbackUsed(reason: string) {
  lastApiStatus = { usingFallback: true, reason };
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 7000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: options.signal || controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function safeJson<T = any>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function syncLanguagePreference(language: string): Promise<void> {
  try {
    const headers = await getAuthHeader();
    if (!headers.Authorization) return;
    await fetchWithTimeout(`${API_BASE_URL}/profile`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ preferred_language: language }),
    });
  } catch (_e) {
    // Non-fatal, offline storage is primary on device
  }
}

export const STORAGE_KEYS = {
  SAVED_CAREERS: '@margdarshak_saved_careers',
  SAVED_RESOURCES: '@margdarshak_saved_resources',
  USER_PROGRESS: '@margdarshak_user_progress',
  CACHED_ROADMAPS: '@margdarshak_cached_roadmaps',
  CACHED_OPPORTUNITIES: '@margdarshak_cached_opportunities',
  CACHED_RECOMMENDATIONS: '@margdarshak_cached_recommendations',
  CACHED_PROFILE: '@margdarshak_cached_profile',
  DEV_SESSION: '@margdarshak_dev_session',
  AUTH_TOKEN: '@margdarshak_auth_token',
  ADMIN_CUSTOM_CAREERS: '@margdarshak_admin_custom_careers',
  ADMIN_CUSTOM_SKILLS: '@margdarshak_admin_custom_skills',
  ADMIN_CUSTOM_OPPS: '@margdarshak_admin_custom_opps',
};

export async function getAuthHeader(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  try {
    const storedJwt = await AsyncStorage.getItem(STORAGE_KEYS.AUTH_TOKEN);
    if (storedJwt) {
      headers.Authorization = `Bearer ${storedJwt}`;
      return headers;
    }
  } catch (_e) {}

  if (isSupabaseConfigured && supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
        return headers;
      }
    } catch (_e) {}
  }

  try {
    const devSession = await AsyncStorage.getItem(STORAGE_KEYS.DEV_SESSION);
    if (devSession) {
      const parsed = JSON.parse(devSession);
      if (parsed?.id) {
        headers.Authorization = 'Bearer dev-mobile-token';
        headers['X-Dev-User-Id'] = parsed.id;
        return headers;
      }
    }
  } catch (_e) {}

  return headers;
}

export async function authRegisterApi(payload: {
  email: string;
  password: string;
  full_name: string;
  preferred_language?: string;
}): Promise<{ ok: boolean; data?: any; error?: string; isAuthFailure?: boolean; isNetworkError?: boolean }> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await safeJson<any>(res);
    if (res.ok && json?.success && json.data?.token) {
      markRemoteOk();
      return { ok: true, data: json.data };
    }
    return {
      ok: false,
      error: json?.message || `Registration failed (${res.status})`,
      isAuthFailure: res.status >= 400 && res.status < 500,
    };
  } catch (err: any) {
    markFallbackUsed('Offline registration mode');
    return { ok: false, error: err?.message || 'Network unavailable', isNetworkError: true };
  }
}

export async function authLoginApi(payload: {
  email: string;
  password: string;
}): Promise<{ ok: boolean; data?: any; error?: string; isAuthFailure?: boolean; isNetworkError?: boolean }> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await safeJson<any>(res);
    if (res.ok && json?.success && json.data?.token) {
      markRemoteOk();
      return { ok: true, data: json.data };
    }
    return {
      ok: false,
      error: json?.message || `Login failed (${res.status})`,
      isAuthFailure: res.status >= 400 && res.status < 500,
    };
  } catch (err: any) {
    markFallbackUsed('Offline authentication check');
    return { ok: false, error: err?.message || 'Network unavailable', isNetworkError: true };
  }
}

export interface ApiUserProfile {
  id?: string;
  user_id?: string;
  full_name: string;
  phone?: string | null;
  preferred_language: string;
  current_education_level: string;
  educational_stream?: string | null;
  course_or_specialization?: string | null;
  graduation_year?: string | null;
  state: string;
  district: string;
  willingness_to_relocate?: string;
  preferred_learning_method?: string | null;
  skills?: Array<{
    skill_id: string;
    proficiency_level: string;
    skill?: { name: string; category?: string };
  }>;
  interests?: Array<{
    category_id?: string;
    interest_id?: string;
    name?: string;
  }>;
}

export interface ApiAssessmentQuestion {
  id: string;
  section: string;
  question_key: string;
  question_text: string;
  question_type: string;
  display_order: number;
  options: Array<{
    id: string;
    question_id: string;
    option_key: string;
    option_text: string;
    subtext?: string;
    display_order: number;
  }>;
}

export interface ApiRecommendation {
  id: string;
  user_id?: string;
  career_id: string;
  match_score: number;
  match_reasons: string[];
  status?: string;
  career?: ApiCareer;
}

export interface ApiSkillMaster {
  id: string;
  name: string;
  category: string;
  description?: string;
}

export interface ApiCareer {
  id: string;
  slug: string;
  title: string;
  minimum_education: string;
  estimated_salary_range: string;
  training_duration: string;
  growth_demand: 'high' | 'steady' | 'emerging';
  is_active?: boolean;
  category?: {
    id: string;
    code: string;
    name: string;
    icon_name?: string;
  };
  translation?: {
    title: string;
    description: string;
    job_responsibilities?: string;
    pathway_summary?: string;
  };
  skills?: Array<{
    skill_id: string;
    name: string;
    importance: 'required' | 'recommended' | 'optional';
    category: string;
    description?: string;
  }>;
  resources?: Array<{
    id: string;
    title: string;
    resource_type: string;
    provider_name: string;
    url: string;
    is_free: boolean;
  }>;
}

export interface ApiRoadmapStep {
  id: string;
  roadmap_id: string;
  step_number: number;
  title: string;
  description: string;
  learning_objectives: string[];
  estimated_duration: string;
  resource_links: Array<{
    title: string;
    url: string;
    type?: string;
    provider?: string;
    is_free?: boolean;
  }>;
  action_cta?: string;
  schemes_applicable: string[];
  user_progress?: {
    status: 'not_started' | 'in_progress' | 'completed';
    completed_at?: string | null;
    notes?: string | null;
  };
}

export interface ApiRoadmap {
  id: string;
  career_id: string;
  title: string;
  total_stages: number;
  estimated_duration: string;
  steps: ApiRoadmapStep[];
}

export interface ApiOpportunity {
  id: string;
  title: string;
  ministry_or_agency: string;
  category: 'internship' | 'job' | 'scholarship' | 'skilling' | 'free_course' | 'training_program' | string;
  financial_benefit: string;
  eligibility_criteria: string;
  portal_url: string;
  deadline_notice?: string;
  is_active: boolean;
}

// ----------------------------------------------------
// Career Catalog API
// ----------------------------------------------------

export interface ApiCareerCategory {
  id: string;
  code: string;
  name: string;
  icon_name?: string;
  display_order?: number;
}

export interface ApiJobPortal {
  id: string;
  name: string;
  url: string;
  portal_type: 'government' | 'private' | 'hybrid' | 'apprenticeship' | 'skilling' | string;
  description: string;
  target_users: string;
  opportunity_categories: string[];
  geographic_coverage: string;
  application_method: string;
  language_availability: string[];
  verification_status: string;
  last_checked_date: string;
}

export async function fetchCareerCategories(lang = 'en'): Promise<ApiCareerCategory[]> {
  try {
    const url = new URL(`${API_BASE_URL}/careers/categories`);
    url.searchParams.set('lang', lang);
    const res = await fetchWithTimeout(url.toString(), { headers: await getAuthHeader() });
    const data = await safeJson<any>(res);
    if (res.ok && data?.success && Array.isArray(data.data) && data.data.length > 0) {
      markRemoteOk();
      return data.data;
    }
    markFallbackUsed('Serving offline career categories catalog');
  } catch {
    markFallbackUsed('Unable to reach server; showing offline career categories');
  }
  return getFallbackCategoriesFromCatalog(lang);
}

export async function fetchJobPortals(portalType?: string, lang = 'en'): Promise<ApiJobPortal[]> {
  try {
    const url = new URL(`${API_BASE_URL}/opportunities/portals`);
    url.searchParams.set('lang', lang);
    if (portalType && portalType !== 'all') {
      url.searchParams.set('portal_type', portalType);
    }
    const res = await fetchWithTimeout(url.toString(), { headers: await getAuthHeader() });
    const data = await safeJson<any>(res);
    if (res.ok && data?.success && Array.isArray(data.data) && data.data.length > 0) {
      markRemoteOk();
      return data.data;
    }
    markFallbackUsed('Showing verified offline portal directory');
  } catch {
    markFallbackUsed('Unable to reach server; showing verified offline portals');
  }
  return getFallbackPortalsFromCatalog(portalType, lang);
}

export async function fetchCareers(
  lang = 'en',
  categoryId?: string,
  search?: string,
  categoryCode?: string
): Promise<ApiCareer[]> {
  try {
    const url = new URL(`${API_BASE_URL}/careers`);
    url.searchParams.set('lang', lang);
    url.searchParams.set('limit', '100');
    if (categoryId && categoryId !== 'All') url.searchParams.set('category_id', categoryId);
    if (categoryCode && categoryCode !== 'All' && categoryCode !== 'all') {
      url.searchParams.set('category_code', categoryCode);
    }
    if (search) url.searchParams.set('search', search);

    const res = await fetchWithTimeout(url.toString(), {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && Array.isArray(data?.data) && data.data.length > 0) {
      markRemoteOk();
      return data.data;
    }
    markFallbackUsed('Showing full offline career catalog');
  } catch (_e) {
    markFallbackUsed('Unable to reach server; showing offline career catalog');
  }

  return getFallbackCareersFromCatalog(lang, categoryId, search, categoryCode);
}

export async function fetchCareerDetails(careerId: string, lang = 'en'): Promise<ApiCareer | null> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/careers/${careerId}?lang=${lang}`, {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && data?.data) {
      markRemoteOk();
      return data.data;
    }
    markFallbackUsed('Showing offline career details');
  } catch (_e) {
    markFallbackUsed('Unable to reach server; showing offline career details');
  }

  return getFallbackCareerByIdFromCatalog(careerId, lang);
}

export interface ApiRoadmapSummary {
  id: string;
  career_id: string;
  career_slug?: string;
  career_title: string;
  title: string;
  total_stages: number;
  estimated_duration: string;
}

export async function fetchRoadmapsList(lang = 'en'): Promise<ApiRoadmapSummary[]> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/roadmaps?lang=${lang}`, {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && Array.isArray(data?.data) && data.data.length > 0) {
      markRemoteOk();
      return data.data;
    }
  } catch (_e) {
    // Offline fallback below
  }

  return (FALLBACK_ROADMAPS_RAW as any[]).map((rm) => {
    const c = (FALLBACK_CAREERS_RAW as any[]).find((item) => item.id === rm.career_id);
    const tr = c?.translations?.[lang] || c?.translations?.en;
    return {
      id: rm.id,
      career_id: rm.career_id,
      career_slug: c?.slug,
      career_title: tr?.title || c?.title || rm.title,
      title: rm.title,
      total_stages: rm.total_stages || rm.steps?.length || 4,
      estimated_duration: rm.estimated_duration || '6 Months',
    };
  });
}

// ----------------------------------------------------
// Personalized Roadmap & Progress API
// ----------------------------------------------------

export async function fetchCareerRoadmap(careerId: string, lang = 'en'): Promise<ApiRoadmap> {
  let roadmap: ApiRoadmap | null = null;
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/roadmaps/career/${careerId}?lang=${lang}`, {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && data?.data) {
      markRemoteOk();
      roadmap = data.data;
      await AsyncStorage.setItem(
        `${STORAGE_KEYS.CACHED_ROADMAPS}_${careerId}_${lang}`,
        JSON.stringify(data.data)
      );
    } else {
      markFallbackUsed('Showing offline roadmap blueprint');
    }
  } catch (_e) {
    markFallbackUsed('Unable to reach server; loaded cached or offline roadmap');
  }

  if (!roadmap) {
    const cached = await AsyncStorage.getItem(`${STORAGE_KEYS.CACHED_ROADMAPS}_${careerId}_${lang}`);
    if (cached) {
      try {
        roadmap = JSON.parse(cached);
      } catch (_e) {}
    }
    if (!roadmap) {
      roadmap = getFallbackRoadmapFromCatalog(careerId, lang);
    }
  }

  // Merge locally persisted offline progress into roadmap steps
  try {
    const rawProgress = await AsyncStorage.getItem(STORAGE_KEYS.USER_PROGRESS);
    if (rawProgress && roadmap) {
      const progressMap = JSON.parse(rawProgress);
      roadmap.steps = roadmap.steps.map((st) => {
        if (progressMap[st.id]) {
          return {
            ...st,
            user_progress: {
              status: progressMap[st.id].status || 'not_started',
              completed_at: progressMap[st.id].completed_at ?? null,
              notes: progressMap[st.id].notes ?? null,
            },
          };
        }
        return st;
      });
    }
  } catch (_e) {}

  return roadmap!;
}

export async function updateStepProgress(
  stepId: string,
  status: 'not_started' | 'in_progress' | 'completed',
  notes?: string
): Promise<{ success: boolean }> {
  try {
    const res = await fetch(`${API_BASE_URL}/roadmaps/progress`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify({
        roadmap_step_id: stepId,
        status,
        notes,
      }),
    });

    if (res.ok) {
      return { success: true };
    }
  } catch (_e) {
    // Sync to local storage offline
  }

  // Persist offline progress in AsyncStorage
  const rawProgress = await AsyncStorage.getItem(STORAGE_KEYS.USER_PROGRESS);
  const progressMap = rawProgress ? JSON.parse(rawProgress) : {};
  progressMap[stepId] = {
    status,
    notes,
    completed_at: status === 'completed' ? new Date().toISOString() : null,
  };
  await AsyncStorage.setItem(STORAGE_KEYS.USER_PROGRESS, JSON.stringify(progressMap));

  return { success: true };
}

// ----------------------------------------------------
// Opportunities & Government Schemes API
// ----------------------------------------------------

export async function fetchOpportunities(category?: string, lang = 'en'): Promise<ApiOpportunity[]> {
  try {
    const url = new URL(`${API_BASE_URL}/opportunities`);
    url.searchParams.set('lang', lang);
    if (category && category !== 'All' && category !== 'all') {
      url.searchParams.set('category', category.toLowerCase());
    }

    const res = await fetchWithTimeout(url.toString(), {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && Array.isArray(data?.data) && data.data.length > 0) {
      markRemoteOk();
      if (!category || category === 'All' || category === 'all') {
        await AsyncStorage.setItem(STORAGE_KEYS.CACHED_OPPORTUNITIES, JSON.stringify(data.data));
      }
      return data.data;
    }
    markFallbackUsed('Showing offline verified opportunities catalog');
  } catch (_e) {
    markFallbackUsed('Unable to reach server; showing offline opportunities');
  }

  return getFallbackOpportunitiesFromCatalog(category, lang);
}

// ----------------------------------------------------
// Bookmarks & Saved Careers API
// ----------------------------------------------------

export async function fetchSavedCareers(lang = 'en'): Promise<string[]> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/saved-careers?lang=${lang}`, {
      headers: await getAuthHeader(),
    });
    const data = await safeJson<any>(res);
    if (res.ok && Array.isArray(data?.data)) {
      const ids = data.data.map((sc: any) => sc.career_id);
      await AsyncStorage.setItem(STORAGE_KEYS.SAVED_CAREERS, JSON.stringify(ids));
      return ids;
    }
  } catch (_e) {
    // Fallback to local
  }

  const raw = await AsyncStorage.getItem(STORAGE_KEYS.SAVED_CAREERS);
  try {
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function toggleSaveCareer(careerId: string, isSaved: boolean): Promise<boolean> {
  try {
    const headers = await getAuthHeader();
    if (isSaved) {
      await fetch(`${API_BASE_URL}/saved-careers/${careerId}`, {
        method: 'DELETE',
        headers,
      });
    } else {
      await fetch(`${API_BASE_URL}/saved-careers`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ career_id: careerId }),
      });
    }
  } catch (_e) {
    // Continue with local storage
  }

  const raw = await AsyncStorage.getItem(STORAGE_KEYS.SAVED_CAREERS);
  let savedIds: string[] = raw ? JSON.parse(raw) : [];

  if (isSaved) {
    savedIds = savedIds.filter((id) => id !== careerId);
  } else {
    if (!savedIds.includes(careerId)) savedIds.push(careerId);
  }

  await AsyncStorage.setItem(STORAGE_KEYS.SAVED_CAREERS, JSON.stringify(savedIds));
  return !isSaved;
}

export async function fetchBookmarkedResources(): Promise<string[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/bookmarks/resources`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      const urls = (data.data || []).map((bm: any) => bm.url);
      await AsyncStorage.setItem(STORAGE_KEYS.SAVED_RESOURCES, JSON.stringify(urls));
      return urls;
    }
  } catch (_e) {
    // Offline
  }

  const raw = await AsyncStorage.getItem(STORAGE_KEYS.SAVED_RESOURCES);
  return raw ? JSON.parse(raw) : [];
}

export async function toggleBookmarkResource(resource: {
  title: string;
  url: string;
  provider_name?: string;
  type?: string;
}, isBookmarked: boolean): Promise<boolean> {
  try {
    const headers = await getAuthHeader();
    if (isBookmarked) {
      await fetch(`${API_BASE_URL}/bookmarks/resources/${encodeURIComponent(resource.url)}`, {
        method: 'DELETE',
        headers,
      });
    } else {
      await fetch(`${API_BASE_URL}/bookmarks/resources`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: resource.title,
          url: resource.url,
          provider_name: resource.provider_name,
          resource_type: resource.type || 'portal',
        }),
      });
    }
  } catch (_e) {
    // Fallback
  }

  const raw = await AsyncStorage.getItem(STORAGE_KEYS.SAVED_RESOURCES);
  let urls: string[] = raw ? JSON.parse(raw) : [];

  if (isBookmarked) {
    urls = urls.filter((u) => u !== resource.url);
  } else {
    if (!urls.includes(resource.url)) urls.push(resource.url);
  }

  await AsyncStorage.setItem(STORAGE_KEYS.SAVED_RESOURCES, JSON.stringify(urls));
  return !isBookmarked;
}

// ----------------------------------------------------
// Fallback Data Fixtures (Multilingual)
// ----------------------------------------------------

// Fallback helpers now powered cleanly by localRecommendationEngine (44 careers, 44 roadmaps, 40 opportunities)

// ----------------------------------------------------
// Student Profile & Skills APIs
// ----------------------------------------------------

export async function fetchUserProfile(): Promise<ApiUserProfile | null> {
  try {
    const headers = await getAuthHeader();
    if (headers.Authorization) {
      const res = await fetchWithTimeout(`${API_BASE_URL}/profile`, { headers });
      const json = await safeJson<any>(res);
      if (res.ok && json?.data !== undefined) {
        markRemoteOk();
        const rawData = json.data;
        const innerProfile = rawData?.profile !== undefined ? rawData.profile : rawData;
        if (!innerProfile) {
          return null;
        }
        const merged: ApiUserProfile = {
          ...innerProfile,
          skills: Array.isArray(rawData?.skills) ? rawData.skills : innerProfile.skills || [],
          interests: Array.isArray(rawData?.interests) ? rawData.interests : innerProfile.interests || [],
        };
        await AsyncStorage.setItem(STORAGE_KEYS.CACHED_PROFILE, JSON.stringify(merged));
        return merged;
      }
    }
  } catch (_e) {}

  const cached = await AsyncStorage.getItem(STORAGE_KEYS.CACHED_PROFILE);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (_e) {}
  }
  return null;
}

export async function upsertUserProfile(profile: Partial<ApiUserProfile>): Promise<ApiUserProfile> {
  try {
    const headers = await getAuthHeader();
    if (headers.Authorization) {
      const res = await fetchWithTimeout(`${API_BASE_URL}/profile`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(profile),
      });
      const data = await safeJson<any>(res);
      if (res.ok && data?.data) {
        markRemoteOk();
        const saved = data.data?.profile || data.data;
        await AsyncStorage.setItem(STORAGE_KEYS.CACHED_PROFILE, JSON.stringify(saved));
        return saved;
      }
    }
  } catch (_e) {}

  const fallback: ApiUserProfile = {
    full_name: profile.full_name || '',
    current_education_level: profile.current_education_level || '10th_standard',
    state: profile.state || '',
    district: profile.district || '',
    preferred_language: profile.preferred_language || 'en',
    willingness_to_relocate: profile.willingness_to_relocate || 'within_district',
    educational_stream: profile.educational_stream || null,
    course_or_specialization: profile.course_or_specialization || null,
    graduation_year: profile.graduation_year || null,
    preferred_learning_method: profile.preferred_learning_method || 'practical_hands_on',
  };
  await AsyncStorage.setItem(STORAGE_KEYS.CACHED_PROFILE, JSON.stringify(fallback));
  return fallback;
}

export async function setUserSkillsApi(
  skills: Array<{ skill_id: string; proficiency_level: 'beginner' | 'intermediate' | 'advanced' }>
): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE_URL}/profile/skills`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify({ skills }),
    });
    return res.ok;
  } catch (_e) {
    return false;
  }
}

export async function setUserInterestsApi(interestIds: string[]): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE_URL}/profile/interests`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify({ interest_ids: interestIds }),
    });
    return res.ok;
  } catch (_e) {
    return false;
  }
}

// ----------------------------------------------------
// Assessment & Recommendation APIs
// ----------------------------------------------------

export async function fetchAssessmentQuestions(lang = 'en', section?: string): Promise<ApiAssessmentQuestion[]> {
  try {
    const url = new URL(`${API_BASE_URL}/assessments/questions`);
    url.searchParams.set('lang', lang);
    if (section) url.searchParams.set('section', section);

    const res = await fetch(url.toString(), {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.data) && data.data.length > 0) {
        return data.data;
      }
    }
  } catch (_e) {}

  return getFallbackAssessmentQuestions(lang, section);
}

export async function submitAssessmentResponses(
  responses: Array<{
    question_id: string;
    selected_option_ids: string[];
    rating_value?: string | null;
    text_response?: string | null;
  }>
): Promise<{ success: boolean; data?: any }> {
  const res = await fetch(`${API_BASE_URL}/assessments/responses`, {
    method: 'POST',
    headers: await getAuthHeader(),
    body: JSON.stringify({ responses }),
  });
  const result = await res.json();
  if (!res.ok) {
    throw new Error(result.message || `Assessment submission failed (${res.status})`);
  }
  return { success: true, data: result.data };
}

export async function fetchUserAssessmentResponses(): Promise<any[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/assessments/responses`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      return data.data || [];
    }
  } catch (_e) {}

  const raw = await AsyncStorage.getItem('@margdarshak_offline_responses');
  return raw ? [JSON.parse(raw)] : [];
}

export async function fetchRecommendations(lang = 'en'): Promise<ApiRecommendation[]> {
  try {
    const headers = await getAuthHeader();
    if (headers.Authorization) {
      const res = await fetchWithTimeout(`${API_BASE_URL}/recommendations?lang=${lang}`, { headers });
      const data = await safeJson<any>(res);
      if (res.ok && Array.isArray(data?.data)) {
        markRemoteOk();
        if (data.data.length > 0) {
          await AsyncStorage.setItem(STORAGE_KEYS.CACHED_RECOMMENDATIONS, JSON.stringify(data.data));
        }
        return data.data;
      }
    }
  } catch (_e) {
    markFallbackUsed('Loaded locally generated career matches');
  }

  const cached = await AsyncStorage.getItem(STORAGE_KEYS.CACHED_RECOMMENDATIONS);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (_e) {}
  }

  // If user completed an assessment locally, score all 44 careers dynamically instead of hardcoded items
  const completedRaw = await AsyncStorage.getItem(ASSESSMENT_STORAGE_KEYS.ASSESSMENT_COMPLETED);
  if (completedRaw) {
    try {
      return generateLocalRecommendations(lang, JSON.parse(completedRaw));
    } catch (_e) {}
  }

  return [];
}

export async function generateRecommendations(lang = 'en', payload?: any): Promise<ApiRecommendation[]> {
  try {
    const authHeaders = await getAuthHeader();
    if (authHeaders.Authorization) {
      const res = await fetchWithTimeout(`${API_BASE_URL}/recommendations/generate?lang=${lang}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
        },
        body: payload ? JSON.stringify(payload) : undefined,
      }, 8000);
      const data = await safeJson<any>(res);
      if (res.ok && Array.isArray(data?.data) && data.data.length > 0) {
        markRemoteOk();
        await AsyncStorage.setItem(STORAGE_KEYS.CACHED_RECOMMENDATIONS, JSON.stringify(data.data));
        return data.data;
      }
    }
    markFallbackUsed('Generated career matches using offline AI engine');
  } catch (_e) {
    markFallbackUsed('Backend unreachable; generated career matches using offline AI engine');
  }

  const localRecos = generateLocalRecommendations(lang, payload);
  await AsyncStorage.setItem(STORAGE_KEYS.CACHED_RECOMMENDATIONS, JSON.stringify(localRecos));
  return localRecos;
}

export async function resetAssessmentApi(): Promise<{ ok: boolean; error?: string }> {
  let remoteError: string | undefined;
  try {
    const headers = await getAuthHeader();
    if (headers.Authorization) {
      const res = await fetchWithTimeout(`${API_BASE_URL}/assessments/responses`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        const data = await safeJson<any>(res);
        remoteError = data?.message || `Server returned ${res.status}`;
      }
    }
  } catch (err: any) {
    remoteError = err?.message || 'Network unavailable during assessment reset';
  }

  // Always clear device assessment & recommendation caches cleanly
  await Promise.all([
    AsyncStorage.removeItem(ASSESSMENT_STORAGE_KEYS.ASSESSMENT_DRAFT),
    AsyncStorage.removeItem(ASSESSMENT_STORAGE_KEYS.ASSESSMENT_COMPLETED),
    AsyncStorage.removeItem(ASSESSMENT_STORAGE_KEYS.ACTIVE_CAREER_ID),
    AsyncStorage.removeItem(ASSESSMENT_STORAGE_KEYS.LATEST_RECOMMENDATIONS),
    AsyncStorage.removeItem(STORAGE_KEYS.CACHED_RECOMMENDATIONS),
    AsyncStorage.removeItem(ASSESSMENT_STORAGE_KEYS.OFFLINE_RESPONSES),
  ]);

  return remoteError ? { ok: true, error: remoteError } : { ok: true };
}

export async function fetchRoadmapProgress(): Promise<any[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/roadmaps/progress`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      return data.data || [];
    }
  } catch (_e) {}

  const raw = await AsyncStorage.getItem(STORAGE_KEYS.USER_PROGRESS);
  return raw ? JSON.parse(raw) : [];
}

// ----------------------------------------------------
// Admin Content Management APIs
// ----------------------------------------------------

export async function fetchAdminCareers(): Promise<ApiCareer[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/admin/careers`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.data)) return data.data;
    }
  } catch (_e) {}

  // Fallback to standard careers + locally created admin custom careers
  const [standard, customRaw] = await Promise.all([
    fetchCareers('en'),
    AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_CAREERS),
  ]);
  const custom: ApiCareer[] = customRaw ? JSON.parse(customRaw) : [];
  return [...custom, ...standard];
}

export async function createAdminCareer(
  career: Partial<Omit<ApiCareer, 'category'>> & { category?: string | ApiCareer['category'] }
): Promise<ApiCareer> {
  const catObj =
    typeof career.category === 'string'
      ? {
          id: `cat-${career.category}`,
          code: career.category,
          name: career.category.toUpperCase(),
          icon_name: 'Wrench',
        }
      : career.category || {
          id: 'cat-trades',
          code: 'trades',
          name: 'Vocational Trade',
          icon_name: 'Wrench',
        };

  const newCareer: ApiCareer = {
    id: career.id || `c-admin-${Date.now()}`,
    slug: career.slug || `career-${Date.now()}`,
    title: career.title || 'New Vocational Pathway',
    minimum_education: career.minimum_education || '10th Pass',
    estimated_salary_range: career.estimated_salary_range || '₹20,000 - ₹35,000 / month',
    training_duration: career.training_duration || '3 - 6 Months',
    growth_demand: career.growth_demand || 'high',
    is_active: true,
    category: catObj,
    translation: career.translation || {
      title: career.title || 'New Vocational Pathway',
      description: 'Practical certified skill pathway created via Admin Content Manager.',
    },
    skills: career.skills || [],
    resources: career.resources || [],
  };

  try {
    const res = await fetch(`${API_BASE_URL}/admin/careers`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify(newCareer),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.data) return data.data;
    }
  } catch (_e) {}

  // Offline resilience
  const customRaw = await AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_CAREERS);
  const customList: ApiCareer[] = customRaw ? JSON.parse(customRaw) : [];
  customList.unshift(newCareer);
  await AsyncStorage.setItem(STORAGE_KEYS.ADMIN_CUSTOM_CAREERS, JSON.stringify(customList));

  return newCareer;
}

export async function toggleAdminCareer(careerId: string, isActive: boolean): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE_URL}/admin/careers/${careerId}`, {
      method: 'PUT',
      headers: await getAuthHeader(),
      body: JSON.stringify({ is_active: isActive }),
    });
    if (res.ok) return true;
  } catch (_e) {}

  return true;
}

export async function fetchAdminSkills(): Promise<ApiSkillMaster[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/admin/skills`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.data)) return data.data;
    }
  } catch (_e) {}

  try {
    const resMaster = await fetch(`${API_BASE_URL}/profile/skills/master`, {
      headers: await getAuthHeader(),
    });
    if (resMaster.ok) {
      const data = await resMaster.json();
      if (Array.isArray(data.data)) return data.data;
    }
  } catch (_e) {}

  const customRaw = await AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_SKILLS);
  const custom: ApiSkillMaster[] = customRaw ? JSON.parse(customRaw) : [];

  const defaultSkills: ApiSkillMaster[] = [
    { id: 'sk-1', name: 'Solar PV Installation', category: 'trade', description: 'Mounting arrays, earthing, safety' },
    { id: 'sk-2', name: 'Electrical Inverter Wiring', category: 'trade', description: 'AC/DC cable routing' },
    { id: 'sk-3', name: 'Multimeter & Circuit Testing', category: 'technical', description: 'Continuity & voltage diagnosis' },
    { id: 'sk-4', name: 'Drone Piloting (DGCA)', category: 'technical', description: 'Agricultural spray trajectory' },
    { id: 'sk-5', name: 'HTML & Responsive Web', category: 'technical', description: 'Semantic frontend markup' },
    { id: 'sk-6', name: 'Customer Communication', category: 'soft_skill', description: 'Vernacular customer interaction' },
  ];

  return [...custom, ...defaultSkills];
}

export async function createAdminSkill(skill: Partial<ApiSkillMaster>): Promise<ApiSkillMaster> {
  const newSkill: ApiSkillMaster = {
    id: skill.id || `sk-admin-${Date.now()}`,
    name: skill.name || 'New Technical Skill',
    category: skill.category || 'trade',
    description: skill.description || 'Verified vocational skill standard',
  };

  try {
    const res = await fetch(`${API_BASE_URL}/admin/skills`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify(newSkill),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.data) return data.data;
    }
  } catch (_e) {}

  const customRaw = await AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_SKILLS);
  const customList: ApiSkillMaster[] = customRaw ? JSON.parse(customRaw) : [];
  customList.unshift(newSkill);
  await AsyncStorage.setItem(STORAGE_KEYS.ADMIN_CUSTOM_SKILLS, JSON.stringify(customList));

  return newSkill;
}

export async function fetchAdminOpportunities(): Promise<ApiOpportunity[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/admin/opportunities`, {
      headers: await getAuthHeader(),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.data)) return data.data;
    }
  } catch (_e) {}

  const [standard, customRaw] = await Promise.all([
    fetchOpportunities('all', 'en'),
    AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_OPPS),
  ]);
  const custom: ApiOpportunity[] = customRaw ? JSON.parse(customRaw) : [];
  return [...custom, ...standard];
}

export async function createAdminOpportunity(opp: Partial<ApiOpportunity>): Promise<ApiOpportunity> {
  const newOpp: ApiOpportunity = {
    id: opp.id || `opp-admin-${Date.now()}`,
    title: opp.title || 'Government Vocational Skilling Scheme',
    ministry_or_agency: opp.ministry_or_agency || 'Ministry of Skill Development & Entrepreneurship (MSDE)',
    category: opp.category || 'skilling',
    financial_benefit: opp.financial_benefit || '100% Free Government Certification & Stipend Support',
    eligibility_criteria: opp.eligibility_criteria || 'Ages 15-45, School/College youth in state',
    portal_url: opp.portal_url || 'https://www.skillindiadigital.gov.in',
    deadline_notice: opp.deadline_notice || 'Rolling Admissions Active',
    is_active: true,
  };

  try {
    const res = await fetch(`${API_BASE_URL}/admin/opportunities`, {
      method: 'POST',
      headers: await getAuthHeader(),
      body: JSON.stringify(newOpp),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.data) return data.data;
    }
  } catch (_e) {}

  const customRaw = await AsyncStorage.getItem(STORAGE_KEYS.ADMIN_CUSTOM_OPPS);
  const customList: ApiOpportunity[] = customRaw ? JSON.parse(customRaw) : [];
  customList.unshift(newOpp);
  await AsyncStorage.setItem(STORAGE_KEYS.ADMIN_CUSTOM_OPPS, JSON.stringify(customList));

  return newOpp;
}

// ----------------------------------------------------
// Fallback Data Fixtures (Questions & Recommendations)
// ----------------------------------------------------

function getFallbackAssessmentQuestions(lang = 'en', section?: string): ApiAssessmentQuestion[] {
  const isTe = lang === 'te';
  const isHi = lang === 'hi';

  const questions: ApiAssessmentQuestion[] = [
    {
      id: 'q-interests-1',
      section: 'interests',
      question_key: 'sector_interests',
      question_text: isTe
        ? 'మీకు ఏ రంగాలపై అత్యంత ఆసక్తి ఉంది?'
        : isHi
        ? 'आपकी किस क्षेत्र में सबसे अधिक रुचि है?'
        : 'Which career sectors spark your curiosity?',
      question_type: 'chips',
      display_order: 1,
      options: [
        { id: 'opt-tech', question_id: 'q-interests-1', option_key: 'technology', option_text: isTe ? 'సాంకేతికత & కంప్యూటర్లు' : isHi ? 'तकनीक और कंप्यूटर' : 'Technology & Computing', subtext: 'Digital apps & IT', display_order: 1 },
        { id: 'opt-elec', question_id: 'q-interests-1', option_key: 'engineering', option_text: isTe ? 'ఇంజనీరింగ్ & మెకానికల్' : isHi ? 'इंजीनियरिंग और मशीनरी' : 'Engineering & Machinery', subtext: 'Solar & Electrical', display_order: 2 },
        { id: 'opt-agri', question_id: 'q-interests-1', option_key: 'agriculture', option_text: isTe ? 'వ్యవసాయం & ఆర్గానిక్ సాగు' : isHi ? 'आधुनिक कृषि और खेती' : 'Modern Agriculture', subtext: 'Drones & Soil health', display_order: 3 },
        { id: 'opt-health', question_id: 'q-interests-1', option_key: 'healthcare', option_text: isTe ? 'ఆరోగ్యం & వైద్య సేవలు' : isHi ? 'स्वास्थ्य और चिकित्सा सेवा' : 'Healthcare & Wellness', subtext: 'Patient care & Pharmacy', display_order: 4 },
      ],
    },
    {
      id: 'q-skills-1',
      section: 'skills',
      question_key: 'core_strengths',
      question_text: isTe
        ? 'మీ నైపుణ్యాలను ఎలా అంచనా వేస్తారు?'
        : isHi
        ? 'आप अपने कौशल का मूल्यांकन कैसे करते हैं?'
        : 'Rate your familiarity with hands-on trade skills:',
      question_type: 'rating',
      display_order: 2,
      options: [
        { id: 'opt-comm', question_id: 'q-skills-1', option_key: 'communication', option_text: isTe ? 'మాట్లాడటం & భావవ్యక్తీకరణ' : isHi ? 'बातचीत और संवाद' : 'Communication & Customer Interaction', display_order: 1 },
        { id: 'opt-prob', question_id: 'q-skills-1', option_key: 'problem_solving', option_text: isTe ? 'సమస్యల పరిష్కారం' : isHi ? 'समस्या समाधान' : 'Practical Troubleshooting', display_order: 2 },
        { id: 'opt-tool', question_id: 'q-skills-1', option_key: 'tools', option_text: isTe ? 'పరికరాల నిర్వహణ' : isHi ? 'उपकरण और वायरिंग' : 'Tools & Equipment Wiring', display_order: 3 },
      ],
    },
    {
      id: 'q-prefs-1',
      section: 'preferences',
      question_key: 'work_environment',
      question_text: isTe
        ? 'మీరు రోజువారీ పని ఎక్కడ చేయడానికి ఇష్టపడతారు?'
        : isHi
        ? 'आप किस तरह के दैनिक माहौल में काम करना पसंद करेंगे?'
        : 'Where do you prefer to carry out your daily work?',
      question_type: 'single_choice',
      display_order: 3,
      options: [
        { id: 'opt-field', question_id: 'q-prefs-1', option_key: 'field_outdoor', option_text: isTe ? 'ఫీల్డ్ మరియు వర్క్‌షాప్' : isHi ? 'खुले मैदान और कार्यशाला' : 'Outdoors, Fields or Workshop', subtext: 'Active movement on-site', display_order: 1 },
        { id: 'opt-office', question_id: 'q-prefs-1', option_key: 'office_desk', option_text: isTe ? 'కార్యాలయం లేదా కంప్యూటర్' : isHi ? 'कार्यालय या कंप्यूटर डेस्क' : 'Indoor Desk or CSC Center', subtext: 'Calm indoor environment', display_order: 2 },
      ],
    },
  ];

  if (section) {
    return questions.filter((q) => q.section === section);
  }
  return questions;
}

export function getFallbackRecommendations(lang = 'en', payload?: any): ApiRecommendation[] {
  return generateLocalRecommendations(lang, payload);
}
