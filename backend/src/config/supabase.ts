import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';

let adminClientInstance: SupabaseClient | null = null;
let unreachableUntil = 0;

const fetchWithTimeout: typeof fetch = async (input, init) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    return await fetch(input, {
      ...(init || {}),
      signal: init?.signal || controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
};

export const isSupabaseConfigured = (): boolean => {
  return (
    Boolean(env.SUPABASE_URL) &&
    Boolean(env.SUPABASE_ANON_KEY) &&
    !env.SUPABASE_URL.includes('your-project') &&
    !env.SUPABASE_ANON_KEY.includes('your-anon-key')
  );
};

export const isSupabaseReachable = (): boolean => {
  return isSupabaseConfigured() && Date.now() >= unreachableUntil;
};

export const markSupabaseUnreachable = (cooldownMs = 45000): void => {
  unreachableUntil = Date.now() + cooldownMs;
};

export const isSupabaseNetworkError = (err: unknown): boolean => {
  const msg = String((err as any)?.message || (err as any)?.details || err || '').toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('enotfound') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('network') ||
    msg.includes('abort')
  );
};

export const getAdminClient = (): SupabaseClient => {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Supabase credentials are not configured. Please supply valid SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env'
    );
  }

  if (!adminClientInstance) {
    const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY;
    adminClientInstance = createClient(env.SUPABASE_URL, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        fetch: fetchWithTimeout,
      },
    });
  }

  return adminClientInstance;
};

export const getUserClient = (accessToken?: string): SupabaseClient => {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase credentials are not configured in backend .env.');
  }

  // Margdarshak backend-signed HS256 JWTs are already verified in authenticateUser and services scope queries by req.user.id
  const isBackendIssuedToken = (() => {
    if (!accessToken || accessToken.split('.').length !== 3) return false;
    try {
      const payloadJson = Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8');
      const parsed = JSON.parse(payloadJson);
      return parsed?.iss === 'margdarshak-auth';
    } catch {
      return false;
    }
  })();

  if (isBackendIssuedToken) {
    return getAdminClient();
  }

  const isValidJwt = Boolean(accessToken && accessToken.split('.').length === 3);
  if (!isValidJwt) {
    if (env.NODE_ENV !== 'production') {
      return getAdminClient();
    }
    return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        fetch: fetchWithTimeout,
      },
    });
  }

  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      fetch: fetchWithTimeout,
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
};
