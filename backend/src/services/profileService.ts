import {
  getAdminClient,
  getUserClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { Profile, UserSkill, UserInterest } from '../types';
import { MASTER_SKILLS, MASTER_INTERESTS } from '../data/masterCatalog';
import { logger } from '../utils/logger';

// In-memory profile fallback for offline / sandbox / pre-DB sync sessions
const devProfilesMemory = new Map<string, { profile: Profile | null; skills: UserSkill[]; interests: UserInterest[] }>();

export class ProfileService {
  /**
   * Get student profile with their declared skills and interests
   */
  async getProfile(userId: string, token?: string) {
    if (isSupabaseReachable()) {
      const client = token ? getUserClient(token) : getAdminClient();

      try {
        const { data: profile, error: profileError } = await client
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .maybeSingle();

        if (profileError && isSupabaseNetworkError(profileError)) {
          markSupabaseUnreachable();
        } else if (profile) {
          const { data: userSkills } = await client
            .from('user_skills')
            .select(`
              id,
              user_id,
              skill_id,
              proficiency_level,
              created_at,
              skills (
                id,
                name,
                category,
                description
              )
            `)
            .eq('user_id', userId);

          const { data: userInterests } = await client
            .from('user_interests')
            .select(`
              id,
              user_id,
              interest_id,
              created_at,
              interests (
                id,
                code,
                name,
                description
              )
            `)
            .eq('user_id', userId);

          return {
            profile: profile as Profile,
            skills: (userSkills || []).map((us: any) => ({
              id: us.id,
              user_id: us.user_id,
              skill_id: us.skill_id,
              proficiency_level: us.proficiency_level,
              created_at: us.created_at,
              skill: us.skills,
            })) as UserSkill[],
            interests: (userInterests || []).map((ui: any) => ({
              id: ui.id,
              user_id: ui.user_id,
              interest_id: ui.interest_id,
              created_at: ui.created_at,
              interest: ui.interests,
            })) as UserInterest[],
          };
        }
      } catch (err: any) {
        if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
        logger.warn('Error fetching profile from Supabase, checking memory:', err.message);
      }
    }

    if (devProfilesMemory.has(userId)) {
      return devProfilesMemory.get(userId)!;
    }

    return {
      profile: null,
      skills: [] as UserSkill[],
      interests: [] as UserInterest[],
    };
  }

  /**
   * Upsert student profile
   */
  async upsertProfile(userId: string, data: Partial<Profile>, token?: string): Promise<Profile> {
    const now = new Date().toISOString();
    const existing = devProfilesMemory.get(userId)?.profile;

    const fullProfile: Profile = {
      id: userId,
      full_name: data.full_name || existing?.full_name || 'Student',
      phone: data.phone !== undefined ? data.phone : existing?.phone ?? null,
      preferred_language: data.preferred_language || existing?.preferred_language || 'en',
      current_education_level: data.current_education_level || existing?.current_education_level || '10th_standard',
      educational_stream: data.educational_stream !== undefined ? data.educational_stream : existing?.educational_stream ?? null,
      course_or_specialization:
        data.course_or_specialization !== undefined
          ? data.course_or_specialization
          : existing?.course_or_specialization ?? null,
      graduation_year: data.graduation_year !== undefined ? data.graduation_year : existing?.graduation_year ?? null,
      state: data.state !== undefined ? data.state : existing?.state ?? '',
      district: data.district !== undefined ? data.district : existing?.district ?? '',
      willingness_to_relocate: data.willingness_to_relocate || existing?.willingness_to_relocate || 'within_state',
      preferred_learning_method: data.preferred_learning_method || existing?.preferred_learning_method || 'practical_hands_on',
      created_at: existing?.created_at || now,
      updated_at: now,
    };

    const existingEntry = devProfilesMemory.get(userId);
    devProfilesMemory.set(userId, {
      profile: fullProfile,
      skills: existingEntry?.skills || [],
      interests: existingEntry?.interests || [],
    });

    if (!isSupabaseReachable()) {
      return fullProfile;
    }

    try {
      const client = token ? getUserClient(token) : getAdminClient();
      const { data: dbProfile, error } = await client
        .from('profiles')
        .upsert(fullProfile, { onConflict: 'id' })
        .select()
        .single();

      if (error && isSupabaseNetworkError(error)) {
        markSupabaseUnreachable();
      } else if (!error && dbProfile) {
        return dbProfile as Profile;
      }
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Error saving profile to Supabase, saved in local dev memory:', err.message);
    }

    return fullProfile;
  }

  /**
   * Set user's declared skills
   */
  async setUserSkills(
    userId: string,
    skills: Array<{ skill_id: string; proficiency_level: 'beginner' | 'intermediate' | 'advanced' }>,
    token?: string
  ) {
    const userSkills: UserSkill[] = skills.map((s, idx) => {
      const master = MASTER_SKILLS.find((m) => m.id === s.skill_id);
      return {
        id: `uskill-${idx}-${Date.now()}`,
        user_id: userId,
        skill_id: s.skill_id,
        proficiency_level: s.proficiency_level,
        created_at: new Date().toISOString(),
        skill: master
          ? {
              id: master.id,
              name: master.name,
              category: master.category as any,
              description: master.description,
              created_at: new Date().toISOString(),
            }
          : undefined,
      };
    });

    const entry = devProfilesMemory.get(userId);
    if (entry) {
      entry.skills = userSkills;
    } else {
      devProfilesMemory.set(userId, { profile: null, skills: userSkills, interests: [] });
    }

    if (!isSupabaseReachable()) return userSkills;

    try {
      const client = token ? getUserClient(token) : getAdminClient();
      await client.from('user_skills').delete().eq('user_id', userId);
      const rows = skills.map((s) => ({
        user_id: userId,
        skill_id: s.skill_id,
        proficiency_level: s.proficiency_level,
      }));
      const { data, error } = await client.from('user_skills').insert(rows).select();
      if (error && isSupabaseNetworkError(error)) markSupabaseUnreachable();
      else if (!error && data) return data;
    } catch (e: any) {
      if (isSupabaseNetworkError(e)) markSupabaseUnreachable();
      logger.warn('Failed syncing skills to Supabase:', e.message);
    }

    return userSkills;
  }

  /**
   * Set user's declared interests
   */
  async setUserInterests(userId: string, interestIds: string[], token?: string) {
    const userInterests: UserInterest[] = interestIds.map((id, idx) => {
      const master = MASTER_INTERESTS.find((m) => m.id === id || m.code === id);
      return {
        id: `uint-${idx}-${Date.now()}`,
        user_id: userId,
        interest_id: master?.id || id,
        created_at: new Date().toISOString(),
        interest: master
          ? {
              id: master.id,
              code: master.code,
              name: master.name,
              description: master.description,
              created_at: new Date().toISOString(),
            }
          : undefined,
      };
    });

    const entry = devProfilesMemory.get(userId);
    if (entry) {
      entry.interests = userInterests;
    } else {
      devProfilesMemory.set(userId, { profile: null, skills: [], interests: userInterests });
    }

    if (!isSupabaseReachable()) return userInterests;

    try {
      const client = token ? getUserClient(token) : getAdminClient();
      await client.from('user_interests').delete().eq('user_id', userId);
      const rows = interestIds.map((interest_id) => ({
        user_id: userId,
        interest_id,
      }));
      const { data, error } = await client.from('user_interests').insert(rows).select();
      if (error && isSupabaseNetworkError(error)) markSupabaseUnreachable();
      else if (!error && data) return data;
    } catch (e: any) {
      if (isSupabaseNetworkError(e)) markSupabaseUnreachable();
      logger.warn('Failed syncing interests to Supabase:', e.message);
    }

    return userInterests;
  }

  /**
   * Master skills catalog
   */
  async getAllMasterSkills(category?: string) {
    const fallbackSkills = () =>
      (category ? MASTER_SKILLS.filter((s) => s.category === category) : MASTER_SKILLS)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));

    if (!isSupabaseReachable()) return fallbackSkills();

    try {
      const client = getAdminClient();
      let query = client.from('skills').select('*').order('name', { ascending: true });
      if (category) query = query.eq('category', category);
      const { data, error } = await query;
      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        logger.warn('Master skills DB query failed, using fallback catalog:', error.message);
        return fallbackSkills();
      }
      return data && data.length > 0 ? data : fallbackSkills();
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Master skills fetch error, using fallback catalog:', err.message);
      return fallbackSkills();
    }
  }

  async getMasterSkills(category?: string) {
    return this.getAllMasterSkills(category);
  }

  /**
   * Master interests catalog
   */
  async getAllMasterInterests() {
    const fallbackInterests = () =>
      MASTER_INTERESTS.slice().sort((a, b) => a.name.localeCompare(b.name));

    if (!isSupabaseReachable()) return fallbackInterests();

    try {
      const client = getAdminClient();
      const { data, error } = await client.from('interests').select('*').order('name', { ascending: true });
      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        logger.warn('Master interests DB query failed, using fallback catalog:', error.message);
        return fallbackInterests();
      }
      return data && data.length > 0 ? data : fallbackInterests();
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Master interests fetch error, using fallback catalog:', err.message);
      return fallbackInterests();
    }
  }

  async getMasterInterests() {
    return this.getAllMasterInterests();
  }
}

export const profileService = new ProfileService();
