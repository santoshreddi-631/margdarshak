import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import {
  getAdminClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { BadRequestError, ConflictError, UnauthorizedError } from '../utils/appError';
import { logger } from '../utils/logger';
import { LanguageCode } from '../types';
import { profileService } from './profileService';

export interface RegisteredUserRecord {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: string;
  preferred_language: LanguageCode;
  created_at: string;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: string;
  full_name: string;
  iss: 'margdarshak-auth';
  iat: number;
  exp: number;
}

const STORE_DIR = path.join(process.cwd(), 'data');
const STORE_FILE = path.join(STORE_DIR, 'registered-users.json');

export class AuthService {
  private usersByEmail = new Map<string, RegisteredUserRecord>();
  private usersById = new Map<string, RegisteredUserRecord>();
  private storeLoaded = false;

  private ensureStoreLoaded() {
    if (this.storeLoaded) return;
    this.storeLoaded = true;
    try {
      if (fs.existsSync(STORE_FILE)) {
        const raw = fs.readFileSync(STORE_FILE, 'utf-8');
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          for (const u of list) {
            if (u?.email && u?.id) {
              const emailKey = String(u.email).trim().toLowerCase();
              this.usersByEmail.set(emailKey, u);
              this.usersById.set(u.id, u);
            }
          }
        }
      }
    } catch (err: any) {
      logger.warn('Could not load local auth store file (non-fatal):', err.message);
    }
  }

  private persistStore() {
    try {
      if (!fs.existsSync(STORE_DIR)) {
        fs.mkdirSync(STORE_DIR, { recursive: true });
      }
      const list = Array.from(this.usersByEmail.values());
      fs.writeFileSync(STORE_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (err: any) {
      logger.warn('Could not persist local auth store file (memory remains active):', err.message);
    }
  }

  private hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPassword(password: string, storedHash: string): boolean {
    const [salt, expectedHex] = (storedHash || '').split(':');
    if (!salt || !expectedHex) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  signJwt(user: { id: string; email: string; role: string; full_name: string }): string {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payloadObj: AuthTokenPayload = {
      sub: user.id,
      email: user.email,
      role: user.role || 'authenticated',
      full_name: user.full_name,
      iss: 'margdarshak-auth',
      iat: now,
      exp: now + 60 * 60 * 24 * 30, // 30 days
    };
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
    const signature = crypto
      .createHmac('sha256', env.AUTH_JWT_SECRET)
      .update(`${header}.${payload}`)
      .digest('base64url');
    return `${header}.${payload}.${signature}`;
  }

  verifyJwt(token: string): { id: string; email: string; role: string; full_name?: string } | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [header, payload, signature] = parts;
      const expectedSig = crypto
        .createHmac('sha256', env.AUTH_JWT_SECRET)
        .update(`${header}.${payload}`)
        .digest('base64url');

      const sigBuf = Buffer.from(signature);
      const expBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return null;
      }

      const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AuthTokenPayload;
      if (decoded.iss !== 'margdarshak-auth' || !decoded.sub || !decoded.email) {
        return null;
      }
      if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }
      return {
        id: decoded.sub,
        email: decoded.email,
        role: decoded.role || 'authenticated',
        full_name: decoded.full_name,
      };
    } catch {
      return null;
    }
  }

  async register(input: {
    email: string;
    password: string;
    full_name: string;
    preferred_language?: LanguageCode;
    current_education_level?: string;
    state?: string;
    district?: string;
  }) {
    this.ensureStoreLoaded();

    const email = String(input.email || '').trim().toLowerCase();
    const password = String(input.password || '');
    const fullName = String(input.full_name || '').trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestError('Please enter a valid email address.');
    }
    if (password.length < 6) {
      throw new BadRequestError('Password must be at least 6 characters long.');
    }
    if (fullName.length < 2) {
      throw new BadRequestError('Please enter your full name (minimum 2 characters).');
    }

    if (this.usersByEmail.has(email)) {
      throw new ConflictError('An account with this email already exists. Please sign in instead.');
    }

    let userId: string = crypto.randomUUID();

    // Sync registration to Supabase Auth if configured and reachable
    if (isSupabaseReachable()) {
      try {
        const adminClient = getAdminClient();
        const { data, error } = await adminClient.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: fullName },
        });
        if (error) {
          if (isSupabaseNetworkError(error)) {
            markSupabaseUnreachable();
          } else if (
            error.message.toLowerCase().includes('already') ||
            error.message.toLowerCase().includes('exists') ||
            error.message.toLowerCase().includes('registered')
          ) {
            throw new ConflictError('An account with this email already exists. Please sign in instead.');
          } else {
            logger.warn('Supabase admin.createUser returned non-fatal error, registering in backend store:', error.message);
          }
        } else if (data?.user?.id) {
          userId = data.user.id;
        }
      } catch (err: any) {
        if (err instanceof ConflictError) throw err;
        if (isSupabaseNetworkError(err)) {
          markSupabaseUnreachable();
        }
        logger.warn('Supabase registration fallback active:', err.message);
      }
    }

    const record: RegisteredUserRecord = {
      id: userId,
      email,
      full_name: fullName,
      password_hash: this.hashPassword(password),
      role: 'authenticated',
      preferred_language: input.preferred_language || 'en',
      created_at: new Date().toISOString(),
    };

    this.usersByEmail.set(email, record);
    this.usersById.set(record.id, record);
    this.persistStore();

    const token = this.signJwt(record);
    const profile = await profileService.upsertProfile(
      record.id,
      {
        full_name: record.full_name,
        preferred_language: record.preferred_language,
        current_education_level: input.current_education_level || '10th_standard',
        state: input.state || '',
        district: input.district || '',
      },
      token
    );

    return {
      user: {
        id: record.id,
        email: record.email,
        full_name: record.full_name,
        role: record.role,
      },
      profile,
      token,
    };
  }

  async login(input: { email: string; password: string }) {
    this.ensureStoreLoaded();

    const email = String(input.email || '').trim().toLowerCase();
    const password = String(input.password || '');

    if (!email || !password) {
      throw new BadRequestError('Email and password are required.');
    }

    const localRecord = this.usersByEmail.get(email);

    // 1. Check Supabase Auth first when reachable if user isn't purely verified locally
    if (isSupabaseReachable()) {
      try {
        const { createClient } = await import('@supabase/supabase-js');
        const anonClient = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data, error } = await anonClient.auth.signInWithPassword({ email, password });
        if (!error && data?.user && data?.session?.access_token) {
          const metaName =
            (data.user.user_metadata?.full_name as string | undefined) ||
            localRecord?.full_name ||
            email.split('@')[0];
          const profData = await profileService.getProfile(data.user.id, data.session.access_token);
          return {
            user: {
              id: data.user.id,
              email: data.user.email || email,
              full_name: profData.profile?.full_name || metaName,
              role: (data.user.app_metadata?.role as string) || 'authenticated',
            },
            profile: profData.profile,
            token: data.session.access_token,
          };
        }
        if (error && isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
        } else if (error && !localRecord) {
          throw new UnauthorizedError('Invalid email or password. Please register first if you are a new user.');
        }
      } catch (err: any) {
        if (err instanceof UnauthorizedError) throw err;
        if (isSupabaseNetworkError(err)) {
          markSupabaseUnreachable();
        }
      }
    }

    // 2. Verify strictly against registered users store
    if (!localRecord) {
      throw new UnauthorizedError('No registered account found for this email. Please register first.');
    }

    if (!this.verifyPassword(password, localRecord.password_hash)) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    const token = this.signJwt(localRecord);
    const profData = await profileService.getProfile(localRecord.id, token);
    const resolvedProfile = profData.profile || {
      id: localRecord.id,
      full_name: localRecord.full_name,
      preferred_language: localRecord.preferred_language,
      current_education_level: '10th_standard',
      state: '',
      district: '',
      created_at: localRecord.created_at,
      updated_at: localRecord.created_at,
    };

    return {
      user: {
        id: localRecord.id,
        email: localRecord.email,
        full_name: resolvedProfile.full_name || localRecord.full_name,
        role: localRecord.role,
      },
      profile: resolvedProfile,
      token,
    };
  }

  async getCurrentUser(userId: string, email?: string, role = 'authenticated', token?: string) {
    this.ensureStoreLoaded();
    const record = this.usersById.get(userId);
    const profData = await profileService.getProfile(userId, token);

    return {
      user: {
        id: userId,
        email: record?.email || email || '',
        full_name: profData.profile?.full_name || record?.full_name || '',
        role: record?.role || role,
      },
      profile: profData.profile,
      skills: profData.skills,
      interests: profData.interests,
    };
  }
}

export const authService = new AuthService();
