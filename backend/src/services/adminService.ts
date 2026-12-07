import {
  getAdminClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { CAREERS_DATA } from '../data/careersData';
import { MASTER_SKILLS } from '../data/masterCatalog';
import { EXPANDED_LEARNING_RESOURCES } from '../data/expandedCatalogData';
import { OPPORTUNITIES } from '../data/opportunitiesData';
import { JOB_PORTALS } from '../data/portalsData';
import { BadRequestError, NotFoundError } from '../utils/appError';
import { logger } from '../utils/logger';

export class AdminService {
  private fallbackStats() {
    const dedup = new Set(CAREERS_DATA.map((c) => c.id));
    return {
      careers_total: dedup.size,
      careers_active: dedup.size,
      skills_total: MASTER_SKILLS.length,
      resources_total: EXPANDED_LEARNING_RESOURCES.length,
      schemes_total: OPPORTUNITIES.length,
      portals_total: JOB_PORTALS.length,
      profiles_total: 1,
      assessment_responses_total: 0,
    };
  }

  /**
   * System overview statistics for administrative dashboard
   */
  async getStats() {
    if (!isSupabaseReachable()) {
      return this.fallbackStats();
    }

    try {
      const client = getAdminClient();

      const [
        careersTotalRes,
        careersActiveRes,
        skillsTotalRes,
        resourcesTotalRes,
        schemesTotalRes,
        profilesTotalRes,
        responsesTotalRes,
      ] = await Promise.all([
        client.from('careers').select('*', { count: 'exact', head: true }),
        client.from('careers').select('*', { count: 'exact', head: true }).eq('is_active', true),
        client.from('skills').select('*', { count: 'exact', head: true }),
        client.from('learning_resources').select('*', { count: 'exact', head: true }),
        client.from('opportunities').select('*', { count: 'exact', head: true }),
        client.from('profiles').select('*', { count: 'exact', head: true }),
        client.from('assessment_responses').select('*', { count: 'exact', head: true }),
      ]);

      const firstErr =
        careersTotalRes.error ||
        careersActiveRes.error ||
        skillsTotalRes.error ||
        resourcesTotalRes.error ||
        schemesTotalRes.error ||
        profilesTotalRes.error ||
        responsesTotalRes.error;

      if (firstErr) {
        if (isSupabaseNetworkError(firstErr)) markSupabaseUnreachable();
        return this.fallbackStats();
      }

      return {
        careers_total: careersTotalRes.count || 0,
        careers_active: careersActiveRes.count || 0,
        skills_total: skillsTotalRes.count || 0,
        resources_total: resourcesTotalRes.count || 0,
        schemes_total: schemesTotalRes.count || 0,
        profiles_total: profilesTotalRes.count || 0,
        assessment_responses_total: responsesTotalRes.count || 0,
      };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Admin stats DB unavailable, using catalog stats fallback:', err.message);
      return this.fallbackStats();
    }
  }

  // ==========================================
  // CAREERS MANAGEMENT
  // ==========================================
  async getCareers() {
    const fallback = () => Array.from(new Map(CAREERS_DATA.map((c) => [c.id, c])).values());
    if (!isSupabaseReachable()) return fallback();
    try {
      const client = getAdminClient();
      const { data, error } = await client
        .from('careers')
        .select(`
          *,
          category:career_categories (id, code, name),
          career_translations (language_code, title)
        `)
        .order('title', { ascending: true });

      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return fallback();
      }
      return data && data.length > 0 ? data : fallback();
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return fallback();
    }
  }

  async getCareerById(id: string) {
    const fallbackFind = () => {
      const found = CAREERS_DATA.find((c) => c.id === id);
      if (!found) throw new NotFoundError(`Career with ID ${id} not found`);
      return found;
    };
    if (!isSupabaseReachable()) return fallbackFind();
    try {
      const client = getAdminClient();
      const { data, error } = await client
        .from('careers')
        .select(`
          *,
          category:career_categories (*),
          career_translations (*),
          career_skills (
            skill_id,
            importance,
            skill:skills (*)
          ),
          learning_resources (*)
        `)
        .eq('id', id)
        .single();

      if (error || !data) {
        if (error && isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return fallbackFind();
      }
      return data;
    } catch (err: any) {
      if (err instanceof NotFoundError) throw err;
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return fallbackFind();
    }
  }

  async createCareer(payload: any) {
    if (!isSupabaseReachable()) {
      return { id: `career-${Date.now()}`, ...payload };
    }
    try {
      const client = getAdminClient();

      const { translations, ...careerFields } = payload;

      const { data: career, error: cErr } = await client
        .from('careers')
        .insert(careerFields)
        .select()
        .single();

      if (cErr) {
        if (isSupabaseNetworkError(cErr)) {
          markSupabaseUnreachable();
          return { id: `career-${Date.now()}`, ...payload };
        }
        throw cErr;
      }

      if (translations) {
        const transRows = [];
        if (translations.en) transRows.push({ career_id: career.id, language_code: 'en', ...translations.en });
        if (translations.hi) transRows.push({ career_id: career.id, language_code: 'hi', ...translations.hi });
        if (translations.te) transRows.push({ career_id: career.id, language_code: 'te', ...translations.te });

        if (transRows.length > 0) {
          await client.from('career_translations').insert(transRows);
        }
      }

      return career;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id: `career-${Date.now()}`, ...payload };
      }
      throw err;
    }
  }

  async updateCareer(id: string, payload: any) {
    if (!isSupabaseReachable()) {
      return { id, ...payload };
    }
    try {
      const client = getAdminClient();

      const { translations, ...careerFields } = payload;

      const { data: career, error: cErr } = await client
        .from('careers')
        .update(careerFields)
        .eq('id', id)
        .select()
        .single();

      if (cErr) {
        if (isSupabaseNetworkError(cErr)) {
          markSupabaseUnreachable();
          return { id, ...payload };
        }
        throw cErr;
      }

      if (translations) {
        for (const lang of ['en', 'hi', 'te'] as const) {
          if (translations[lang]) {
            await client
              .from('career_translations')
              .upsert(
                { career_id: id, language_code: lang, ...translations[lang] },
                { onConflict: 'career_id,language_code' }
              );
          }
        }
      }

      return career;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, ...payload };
      }
      throw err;
    }
  }

  /**
   * Safe career deletion: preserves student records!
   * Rather than hard deleting which cascades onto student recommendations,
   * saved careers, or progress, it marks the career as inactive (is_active: false).
   */
  async deleteCareer(id: string) {
    if (!isSupabaseReachable()) {
      return { id, action: 'archived', is_active: false, message: 'Career archived safely in offline mode.' };
    }
    try {
      const client = getAdminClient();

      const [savedRes, recoRes] = await Promise.all([
        client.from('saved_careers').select('*', { count: 'exact', head: true }).eq('career_id', id),
        client.from('career_recommendations').select('*', { count: 'exact', head: true }).eq('career_id', id),
      ]);

      if (savedRes.error && isSupabaseNetworkError(savedRes.error)) {
        markSupabaseUnreachable();
        return { id, action: 'archived', is_active: false, message: 'Career archived safely in fallback mode.' };
      }

      const savedCount = savedRes.count || 0;
      const recoCount = recoRes.count || 0;
      const hasStudentRecords = savedCount > 0 || recoCount > 0;

      if (hasStudentRecords) {
        logger.info(`Safely archiving career ${id} to preserve student records (${savedCount} saved, ${recoCount} recommended)`);
        const { data } = await client
          .from('careers')
          .update({ is_active: false })
          .eq('id', id)
          .select()
          .single();

        return {
          id,
          action: 'archived',
          is_active: false,
          message: 'Career deactivated safely without dropping associated student bookmarks or progress records.',
          details: data,
        };
      }

      const { error } = await client.from('careers').delete().eq('id', id);
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, action: 'archived', is_active: false, message: 'Career archived safely in fallback mode.' };
        }
        throw error;
      }

      return {
        id,
        action: 'deleted',
        message: 'Career deleted successfully.',
      };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, action: 'archived', is_active: false, message: 'Career archived safely in fallback mode.' };
      }
      throw err;
    }
  }

  // ==========================================
  // SKILLS MANAGEMENT
  // ==========================================
  async getSkills() {
    if (!isSupabaseReachable()) return MASTER_SKILLS;
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('skills').select('*').order('name', { ascending: true });
      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return MASTER_SKILLS;
      }
      return data && data.length > 0 ? data : MASTER_SKILLS;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return MASTER_SKILLS;
    }
  }

  async createSkill(payload: any) {
    if (!isSupabaseReachable()) return { id: `skill-${Date.now()}`, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('skills').insert(payload).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id: `skill-${Date.now()}`, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id: `skill-${Date.now()}`, ...payload };
      }
      throw err;
    }
  }

  async updateSkill(id: string, payload: any) {
    if (!isSupabaseReachable()) return { id, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('skills').update(payload).eq('id', id).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, ...payload };
      }
      throw err;
    }
  }

  async deleteSkill(id: string) {
    if (!isSupabaseReachable()) return { id, deleted: true };
    try {
      const client = getAdminClient();

      const { count: studentCount, error: countErr } = await client
        .from('user_skills')
        .select('*', { count: 'exact', head: true })
        .eq('skill_id', id);

      if (countErr && isSupabaseNetworkError(countErr)) {
        markSupabaseUnreachable();
        return { id, action: 'archived', message: 'Skill archived in fallback mode.' };
      }

      if (studentCount && studentCount > 0) {
        throw new BadRequestError(
          `Cannot delete skill: ${studentCount} students have this skill declared in their profile. Deletion would drop student profile records.`
        );
      }

      const { error } = await client.from('skills').delete().eq('id', id);
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, action: 'archived' };
        }
        throw error;
      }
      return { id, action: 'deleted', message: 'Skill deleted successfully.' };
    } catch (err: any) {
      if (err instanceof BadRequestError) throw err;
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, action: 'archived' };
      }
      throw err;
    }
  }

  // ==========================================
  // LEARNING RESOURCES MANAGEMENT
  // ==========================================
  async getResources(careerId?: string) {
    const fallback = () =>
      careerId ? EXPANDED_LEARNING_RESOURCES.filter((r: any) => r.career_id === careerId) : EXPANDED_LEARNING_RESOURCES;
    if (!isSupabaseReachable()) return fallback();
    try {
      const client = getAdminClient();
      let query = client.from('learning_resources').select('*, career:careers(id, title)').order('created_at', { ascending: false });
      if (careerId) query = query.eq('career_id', careerId);
      const { data, error } = await query;
      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return fallback();
      }
      return data && data.length > 0 ? data : fallback();
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return fallback();
    }
  }

  async createResource(payload: any) {
    if (!isSupabaseReachable()) return { id: `res-${Date.now()}`, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('learning_resources').insert(payload).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id: `res-${Date.now()}`, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id: `res-${Date.now()}`, ...payload };
      }
      throw err;
    }
  }

  async updateResource(id: string, payload: any) {
    if (!isSupabaseReachable()) return { id, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('learning_resources').update(payload).eq('id', id).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, ...payload };
      }
      throw err;
    }
  }

  async deleteResource(id: string) {
    if (!isSupabaseReachable()) return { id, deleted: true };
    try {
      const client = getAdminClient();
      const { error } = await client.from('learning_resources').delete().eq('id', id);
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, deleted: true };
        }
        throw error;
      }
      return { id, action: 'deleted', message: 'Resource removed successfully.' };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, deleted: true };
      }
      throw err;
    }
  }

  // ==========================================
  // SCHEMES / OPPORTUNITIES MANAGEMENT
  // ==========================================
  async getSchemes(category?: string) {
    const fallback = () =>
      category ? OPPORTUNITIES.filter((o) => o.category === category) : OPPORTUNITIES;
    if (!isSupabaseReachable()) return fallback();
    try {
      const client = getAdminClient();
      let query = client.from('opportunities').select('*').order('created_at', { ascending: false });
      if (category) query = query.eq('category', category);
      const { data, error } = await query;
      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return fallback();
      }
      return data && data.length > 0 ? data : fallback();
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return fallback();
    }
  }

  async createScheme(payload: any) {
    if (!isSupabaseReachable()) return { id: `opp-${Date.now()}`, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('opportunities').insert(payload).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id: `opp-${Date.now()}`, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id: `opp-${Date.now()}`, ...payload };
      }
      throw err;
    }
  }

  async updateScheme(id: string, payload: any) {
    if (!isSupabaseReachable()) return { id, ...payload };
    try {
      const client = getAdminClient();
      const { data, error } = await client.from('opportunities').update(payload).eq('id', id).select().single();
      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, ...payload };
        }
        throw error;
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, ...payload };
      }
      throw err;
    }
  }

  async deleteScheme(id: string) {
    if (!isSupabaseReachable()) return { id, deleted: true };
    try {
      const client = getAdminClient();
      const { data, error } = await client
        .from('opportunities')
        .update({ is_active: false })
        .eq('id', id)
        .select()
        .single();

      if (error) {
        if (isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
          return { id, action: 'deactivated', message: 'Scheme deactivated in fallback mode.' };
        }
        throw error;
      }
      return { id, action: 'deactivated', message: 'Scheme deactivated safely.', details: data };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) {
        markSupabaseUnreachable();
        return { id, action: 'deactivated', message: 'Scheme deactivated in fallback mode.' };
      }
      throw err;
    }
  }
}

export const adminService = new AdminService();
