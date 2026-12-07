import {
  getAdminClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { MASTER_CATEGORIES, MASTER_SKILLS, LEGACY_CAREER_SKILL_NAME_MAP } from '../data/masterCatalog';
import { CAREERS_DATA } from '../data/careersData';
import { EXPANDED_LEARNING_RESOURCES } from '../data/expandedCatalogData';
import { CareerCategory, LanguageCode } from '../types';
import { NotFoundError } from '../utils/appError';
import { logger } from '../utils/logger';

export interface GetCareersParams {
  lang?: LanguageCode;
  category_id?: string;
  category_code?: string;
  search?: string;
  growth?: string;
  education?: string;
  page?: number;
  limit?: number;
}

export class CareerService {
  /**
   * Get all career categories with localized names
   */
  async getCategories(lang: LanguageCode = 'en'): Promise<CareerCategory[]> {
    if (!isSupabaseReachable()) {
      return this.getMockCategories(lang);
    }

    try {
      const client = getAdminClient();
      const { data, error } = await client
        .from('career_categories')
        .select('*')
        .order('display_order', { ascending: true });

      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        logger.warn('Career categories DB unavailable, using full fallback catalog:', error.message);
        return this.getMockCategories(lang);
      }

      if (!data || data.length === 0) {
        return this.getMockCategories(lang);
      }

      return data.map((c: any) => ({
        id: c.id,
        code: c.code,
        name: (lang === 'hi' && c.name_hi) || (lang === 'te' && c.name_te) || c.name,
        icon_name: c.icon_name,
        display_order: c.display_order,
      }));
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Error fetching career categories, using fallback catalog:', err.message);
      return this.getMockCategories(lang);
    }
  }

  /**
   * Get paginated careers with multilingual translations
   */
  async getCareers(params: GetCareersParams) {
    const lang = params.lang || 'en';
    const page = params.page || 1;
    const limit = params.limit || 100;
    const offset = (page - 1) * limit;

    if (!isSupabaseReachable()) {
      return this.getMockCareers(params);
    }

    try {
      const client = getAdminClient();

      let resolvedCategoryId = params.category_id;
      if (!resolvedCategoryId && params.category_code && params.category_code !== 'All' && params.category_code !== 'all') {
        const { data: catRow, error: catErr } = await client
          .from('career_categories')
          .select('id')
          .eq('code', params.category_code)
          .maybeSingle();
        if (catErr) {
          if (isSupabaseNetworkError(catErr)) markSupabaseUnreachable();
          return this.getMockCareers(params);
        }
        if (catRow?.id) {
          resolvedCategoryId = catRow.id;
        } else {
          return this.getMockCareers(params);
        }
      }

    let query = client
      .from('careers')
      .select(
        `
        id,
        category_id,
        slug,
        title,
        minimum_education,
        estimated_salary_range,
        training_duration,
        growth_demand,
        is_active,
        verification_status,
        source_url,
        official_occupational_code,
        last_verified_date,
        created_at,
        category:career_categories (
          id,
          code,
          name,
          name_hi,
          name_te,
          icon_name
        ),
        translations:career_translations (
          language_code,
          title,
          description,
          job_responsibilities,
          pathway_summary
        ),
        career_skills (
          skill_id,
          importance,
          skills (
            id,
            name,
            name_hi,
            name_te,
            category,
            description
          )
        )
      `,
        { count: 'exact' }
      )
      .eq('is_active', true);

    if (resolvedCategoryId) {
      query = query.eq('category_id', resolvedCategoryId);
    }

    if (params.growth) {
      query = query.eq('growth_demand', params.growth);
    }

    if (params.education) {
      query = query.ilike('minimum_education', `%${params.education}%`);
    }

    if (params.search) {
      query = query.ilike('title', `%${params.search}%`);
    }

    query = query.range(offset, offset + limit - 1).order('id', { ascending: true });

    const { data, count, error } = await query;

    if (error) {
      if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
      logger.warn('Careers DB query failed, using fallback catalog:', error.message);
      return this.getMockCareers(params);
    }

    const mappedCareers = (data || []).map((row: any) => {
      // Find matching translation or fallback to English
      const targetTrans =
        row.translations?.find((t: any) => t.language_code === lang) ||
        row.translations?.find((t: any) => t.language_code === 'en') ||
        {};

      const cat = Array.isArray(row.category) ? row.category[0] : row.category;
      const categoryName =
        (lang === 'hi' && cat?.name_hi) ||
        (lang === 'te' && cat?.name_te) ||
        cat?.name;

      const formattedSkills = (row.career_skills || [])
        .filter((s: any) => s.skills)
        .map((s: any) => ({
          skill_id: s.skill_id,
          importance: s.importance,
          name:
            (lang === 'hi' && s.skills?.name_hi) ||
            (lang === 'te' && s.skills?.name_te) ||
            s.skills?.name ||
            '',
          category: s.skills?.category || '',
          description: s.skills?.description || null,
        }));

      return {
        id: row.id,
        category_id: row.category_id,
        slug: row.slug,
        title: targetTrans.title || row.title,
        minimum_education: row.minimum_education,
        estimated_salary_range: row.estimated_salary_range,
        training_duration: row.training_duration,
        growth_demand: row.growth_demand,
        is_active: row.is_active,
        verification_status: row.verification_status,
        source_url: row.source_url,
        official_occupational_code: row.official_occupational_code,
        last_verified_date: row.last_verified_date,
        created_at: row.created_at,
        category: cat
          ? {
              id: cat.id,
              code: cat.code,
              name: categoryName,
              icon_name: cat.icon_name,
            }
          : undefined,
        translation: {
          title: targetTrans.title || row.title,
          description: targetTrans.description || '',
          job_responsibilities: targetTrans.job_responsibilities || '',
          pathway_summary: targetTrans.pathway_summary || '',
        },
        skills: formattedSkills,
      };
    });

    return {
      careers: mappedCareers,
      meta: {
        page,
        limit,
        total: count || 0,
        total_pages: Math.ceil((count || 0) / limit),
      },
    };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Unexpected error querying careers, using fallback catalog:', err.message);
      return this.getMockCareers(params);
    }
  }

  /**
   * Get single career by ID with translation, skills, and learning resources
   */
  async getCareerById(careerId: string, lang: LanguageCode = 'en') {
    if (!isSupabaseReachable()) {
      return this.getMockCareerById(careerId, lang);
    }

    try {
      const client = getAdminClient();

      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(careerId);
      let careerQuery = client
        .from('careers')
        .select(`
          id,
          category_id,
          slug,
          title,
          minimum_education,
          estimated_salary_range,
          training_duration,
          growth_demand,
          is_active,
          verification_status,
          source_url,
          official_occupational_code,
          last_verified_date,
          created_at,
          category:career_categories (
            id,
            code,
            name,
            name_hi,
            name_te,
            icon_name
          ),
          translations:career_translations (
            language_code,
            title,
            description,
            job_responsibilities,
            pathway_summary
          )
        `);

      if (isUuid) {
        careerQuery = careerQuery.eq('id', careerId);
      } else if (careerId === 'c-1' || careerId === 'solar-technician') {
        careerQuery = careerQuery.eq('id', 'a1000000-0000-0000-0000-000000000001');
      } else if (careerId === 'c-2' || careerId === 'frontend-web-developer') {
        careerQuery = careerQuery.eq('id', 'a1000000-0000-0000-0000-000000000006');
      } else if (careerId === 'c-3') {
        careerQuery = careerQuery.eq('id', 'a1000000-0000-0000-0000-000000000023');
      } else {
        careerQuery = careerQuery.eq('slug', careerId);
      }

      const { data: career, error } = await careerQuery.maybeSingle();

      if (error || !career) {
        if (error && isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return this.getMockCareerById(careerId, lang);
      }

    const c: any = career;

    // 2. Fetch associated skills using resolved career UUID (c.id)
    const { data: skillsData, error: skillsError } = await client
      .from('career_skills')
      .select(`
        skill_id,
        importance,
        skills (
          id,
          name,
          name_hi,
          name_te,
          category,
          description
        )
      `)
      .eq('career_id', c.id);

    if (skillsError) {
      logger.warn('Error fetching skills for career:', skillsError);
    }

    // 3. Fetch learning resources using resolved career UUID (c.id)
    const { data: resourcesData, error: resError } = await client
      .from('learning_resources')
      .select('*')
      .eq('career_id', c.id);

    if (resError) {
      logger.warn('Error fetching resources for career:', resError);
    }

    // Pick translation
    const targetTrans =
      c.translations?.find((t: any) => t.language_code === lang) ||
      c.translations?.find((t: any) => t.language_code === 'en') ||
      {};

    const cat = Array.isArray(c.category) ? c.category[0] : c.category;
    const categoryName =
      (lang === 'hi' && cat?.name_hi) ||
      (lang === 'te' && cat?.name_te) ||
      cat?.name;

    const formattedSkills = (skillsData || []).map((s: any) => ({
      skill_id: s.skill_id,
      importance: s.importance,
      name:
        (lang === 'hi' && s.skills?.name_hi) ||
        (lang === 'te' && s.skills?.name_te) ||
        s.skills?.name ||
        '',
      category: s.skills?.category || '',
      description: s.skills?.description || null,
    }));

    const formattedResources = (resourcesData || []).map((r: any) => ({
      id: r.id,
      title: (lang === 'hi' && r.title_hi) || (lang === 'te' && r.title_te) || r.title,
      resource_type: r.resource_type,
      provider_name: r.provider_name,
      url: r.url,
      is_free: r.is_free,
      language: r.language,
      verification_status: r.verification_status,
      source_url: r.source_url,
      last_verified_date: r.last_verified_date,
    }));

    return {
      id: c.id,
      slug: c.slug,
      title: targetTrans.title || c.title,
      minimum_education: c.minimum_education,
      estimated_salary_range: c.estimated_salary_range,
      training_duration: c.training_duration,
      growth_demand: c.growth_demand,
      verification_status: c.verification_status,
      source_url: c.source_url,
      official_occupational_code: c.official_occupational_code,
      last_verified_date: c.last_verified_date,
      category: {
        id: cat?.id,
        code: cat?.code,
        name: categoryName,
        icon_name: cat?.icon_name,
      },
      translation: {
        language_code: lang,
        title: targetTrans.title || c.title,
        description: targetTrans.description || '',
        job_responsibilities: targetTrans.job_responsibilities || '',
        pathway_summary: targetTrans.pathway_summary || '',
      },
      skills: formattedSkills,
      resources: formattedResources,
    };
    } catch (err: any) {
      if (err instanceof NotFoundError) throw err;
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return this.getMockCareerById(careerId, lang);
    }
  }

  // --- Full 44-Career Offline / Fallback Catalog ---
  private getMockCategories(lang: LanguageCode): CareerCategory[] {
    return MASTER_CATEGORIES.map((c) => ({
      id: c.id,
      code: c.code,
      name: (lang === 'hi' && c.name_hi) || (lang === 'te' && c.name_te) || c.name,
      icon_name: c.icon_name,
      display_order: c.display_order,
    }));
  }

  private resolveSeedSkills(c: any, lang: LanguageCode) {
    return (c.skills || []).map((sk: any) => {
      const mappedName = LEGACY_CAREER_SKILL_NAME_MAP[sk.skill_id];
      const skillObj =
        (mappedName && MASTER_SKILLS.find((m) => m.name.toLowerCase() === mappedName.toLowerCase())) ||
        MASTER_SKILLS.find((m) => m.id === sk.skill_id);
      return {
        skill_id: sk.skill_id,
        importance: sk.importance,
        name:
          (lang === 'hi' && skillObj?.name_hi) ||
          (lang === 'te' && skillObj?.name_te) ||
          skillObj?.name ||
          mappedName ||
          'Vocational Skill',
        category: skillObj?.category || 'technical',
        description: skillObj?.description || null,
      };
    });
  }

  private getMockCareers(params: GetCareersParams) {
    const lang = params.lang || 'en';
    const page = params.page || 1;
    const limit = params.limit || 100;
    const dedupMap = new Map<string, any>();
    for (const c of CAREERS_DATA) {
      dedupMap.set(c.id, c);
    }
    let items = Array.from(dedupMap.values()).sort((a, b) => a.id.localeCompare(b.id));

    if (params.category_id) {
      items = items.filter((c) => c.category_id === params.category_id);
    }
    if (params.category_code && params.category_code !== 'All' && params.category_code !== 'all') {
      const cat = MASTER_CATEGORIES.find((m) => m.code === params.category_code);
      if (cat) items = items.filter((c) => c.category_id === cat.id);
      else items = [];
    }
    if (params.growth) {
      items = items.filter((c) => c.growth_demand === params.growth);
    }
    if (params.education) {
      const eduQ = params.education.toLowerCase();
      items = items.filter((c) => c.minimum_education.toLowerCase().includes(eduQ));
    }
    if (params.search) {
      const q = params.search.toLowerCase();
      items = items.filter((c) => {
        const trans = c.translations?.[lang] || c.translations?.en;
        return (
          c.title.toLowerCase().includes(q) ||
          c.slug.toLowerCase().includes(q) ||
          (trans?.title || '').toLowerCase().includes(q) ||
          (trans?.description || '').toLowerCase().includes(q)
        );
      });
    }

    const total = items.length;
    const offset = (page - 1) * limit;
    const paged = items.slice(offset, offset + limit).map((row) => {
      const cat = MASTER_CATEGORIES.find((m) => m.id === row.category_id);
      const trans = row.translations?.[lang] || row.translations?.en || { title: row.title, description: '', job_responsibilities: '', pathway_summary: '' };
      return {
        id: row.id,
        category_id: row.category_id,
        slug: row.slug,
        title: trans.title || row.title,
        minimum_education: row.minimum_education,
        estimated_salary_range: row.estimated_salary_range,
        training_duration: row.training_duration,
        growth_demand: row.growth_demand,
        is_active: true,
        verification_status: row.verification_status,
        source_url: row.source_url,
        official_occupational_code: row.official_occupational_code,
        last_verified_date: row.last_verified_date,
        created_at: new Date().toISOString(),
        category: cat
          ? {
              id: cat.id,
              code: cat.code,
              name: (lang === 'hi' && cat.name_hi) || (lang === 'te' && cat.name_te) || cat.name,
              icon_name: cat.icon_name,
            }
          : undefined,
        translation: {
          title: trans.title || row.title,
          description: trans.description || '',
          job_responsibilities: trans.job_responsibilities || '',
          pathway_summary: trans.pathway_summary || '',
        },
        skills: this.resolveSeedSkills(row, lang),
      };
    });

    return {
      careers: paged,
      meta: {
        page,
        limit,
        total,
        total_pages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  private getMockCareerById(careerId: string, lang: LanguageCode) {
    const aliasMap: Record<string, string> = {
      'c-1': 'a1000000-0000-0000-0000-000000000001',
      'solar-technician': 'a1000000-0000-0000-0000-000000000001',
      'c-2': 'a1000000-0000-0000-0000-000000000006',
      'frontend-web-developer': 'a1000000-0000-0000-0000-000000000006',
      'c-3': 'a1000000-0000-0000-0000-000000000023',
    };
    const resolved = aliasMap[careerId] || careerId;
    const found = CAREERS_DATA.find(
      (c) => c.id === resolved || c.slug.toLowerCase() === resolved.toLowerCase()
    );
    if (!found) {
      throw new NotFoundError(`Career with ID ${careerId} not found`);
    }
    const cat = MASTER_CATEGORIES.find((m) => m.id === found.category_id);
    const trans = found.translations?.[lang] || found.translations?.en || { title: found.title, description: '', job_responsibilities: '', pathway_summary: '' };
    const resources = EXPANDED_LEARNING_RESOURCES.filter((r: any) => r.career_id === found.id).map((r: any) => ({
      id: r.id,
      title: (lang === 'hi' && r.title_hi) || (lang === 'te' && r.title_te) || r.title,
      resource_type: r.resource_type,
      provider_name: r.provider_name,
      url: r.url,
      is_free: r.is_free,
      language: lang,
    }));

    return {
      id: found.id,
      slug: found.slug,
      title: trans.title || found.title,
      minimum_education: found.minimum_education,
      estimated_salary_range: found.estimated_salary_range,
      training_duration: found.training_duration,
      growth_demand: found.growth_demand,
      verification_status: found.verification_status,
      source_url: found.source_url,
      official_occupational_code: found.official_occupational_code,
      last_verified_date: found.last_verified_date,
      category: cat
        ? {
            id: cat.id,
            code: cat.code,
            name: (lang === 'hi' && cat.name_hi) || (lang === 'te' && cat.name_te) || cat.name,
            icon_name: cat.icon_name,
          }
        : undefined,
      translation: {
        language_code: lang,
        title: trans.title || found.title,
        description: trans.description || '',
        job_responsibilities: trans.job_responsibilities || '',
        pathway_summary: trans.pathway_summary || '',
      },
      skills: this.resolveSeedSkills(found, lang),
      resources,
    };
  }
}

export const careerService = new CareerService();
