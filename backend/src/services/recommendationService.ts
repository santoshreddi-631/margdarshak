import axios from 'axios';
import { env } from '../config/env';
import {
  getAdminClient,
  getUserClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { profileService } from './profileService';
import { assessmentService } from './assessmentService';
import { CareerRecommendation, LanguageCode } from '../types';
import { CAREERS_DATA } from '../data/careersData';
import { MASTER_CATEGORIES, MASTER_SKILLS, LEGACY_CAREER_SKILL_NAME_MAP } from '../data/masterCatalog';
import { logger } from '../utils/logger';

const devRecommendationsMemory = new Map<string, CareerRecommendation[]>();

export class RecommendationService {
  clearUserMemory(userId: string) {
    devRecommendationsMemory.delete(userId);
  }
  /**
   * Request recommendations for a user.
   * Calls FastAPI recommendation service at /api/v1/recommendations; falls back to internal engine if offline.
   */
  async generateRecommendations(
    userId: string,
    token?: string,
    submissionPayload?: any,
    lang: LanguageCode = 'en'
  ): Promise<CareerRecommendation[]> {
    logger.info(`Generating career recommendations for user: ${userId} (lang: ${lang})`);

    // 1. Gather all student profile, skills, interests and assessment inputs
    let profileData: any = null;
    let responses: any[] = [];

    try {
      profileData = await profileService.getProfile(userId, token);
      responses = await assessmentService.getUserResponses(userId, token);
    } catch (e: any) {
      logger.warn('Could not fetch full user profile for recommendations:', e.message);
    }

    const studentProfile = profileData?.profile;

    // Process submissionPayload if passed from frontend assessment submission
    let submittedInterests: Array<{ interest_id: string; code: string; name: string }> = [];
    if (submissionPayload?.interests && Array.isArray(submissionPayload.interests)) {
      submittedInterests = submissionPayload.interests.map((item: any, idx: number) => {
        if (typeof item === 'string') {
          return { interest_id: `i-${idx}`, code: item, name: item.replace(/_/g, ' ') };
        }
        return {
          interest_id: item.interest_id || item.id || `i-${idx}`,
          code: item.code || item.name || '',
          name: item.name || item.code || '',
        };
      });
    }

    let submittedSkills: Array<{ skill_id: string; name: string; category?: string | null; proficiency_level: string }> = [];
    if (submissionPayload?.skills) {
      if (typeof submissionPayload.skills === 'object' && !Array.isArray(submissionPayload.skills)) {
        submittedSkills = Object.entries(submissionPayload.skills).map(([k, v], idx) => ({
          skill_id: `s-${idx}`,
          name: k.replace(/_/g, ' '),
          category: 'technical',
          proficiency_level: (v as string) || 'intermediate',
        }));
      } else if (Array.isArray(submissionPayload.skills)) {
        submittedSkills = submissionPayload.skills.map((s: any, idx: number) => {
          if (typeof s === 'string') {
            return { skill_id: `s-${idx}`, name: s.replace(/_/g, ' '), proficiency_level: 'intermediate' };
          }
          return {
            skill_id: s.skill_id || `s-${idx}`,
            name: s.name || s.skill?.name || '',
            category: s.category || null,
            proficiency_level: s.proficiency_level || 'intermediate',
          };
        });
      }
    }

    const rawEdu =
      submissionPayload?.education?.qualification ||
      submissionPayload?.education_level ||
      submissionPayload?.profile?.current_education_level ||
      studentProfile?.current_education_level ||
      '10th_standard';
    const normEdu = this.normalizeEduLevel(rawEdu);

    const mergedInterests = submittedInterests.length > 0
      ? submittedInterests
      : (profileData?.interests || []).map((i: any) => ({
          interest_id: i.interest_id,
          code: i.interest?.code || i.code || null,
          name: i.interest?.name || i.name || '',
        }));

    const mergedSkills = submittedSkills.length > 0
      ? submittedSkills
      : (profileData?.skills || []).map((s: any) => ({
          skill_id: s.skill_id,
          name: s.skill?.name || s.name || '',
          category: s.skill?.category || s.category || null,
          proficiency_level: s.proficiency_level || 'beginner',
        }));

    const submittedPref = submissionPayload?.preferences || studentProfile?.preferences;
    const rawEnv = String(
      submittedPref?.workEnvironment ||
        submittedPref?.preferred_work_environment ||
        'field_practical'
    ).toLowerCase();
    let workEnv: 'field_practical' | 'office_desk' | 'hybrid' = 'field_practical';
    if (['office_desk', 'desk_remote', 'remote_desk', 'desk', 'office', 'remote_home'].includes(rawEnv)) {
      workEnv = 'office_desk';
    } else if (['hybrid', 'balanced', 'no_preference', 'mixed'].includes(rawEnv)) {
      workEnv = 'hybrid';
    }

    const rawLearn = String(
      submittedPref?.learningStyle ||
        submittedPref?.preferred_learning_method ||
        studentProfile?.preferred_learning_method ||
        'practical_hands_on'
    ).toLowerCase();
    let learningMethod = 'practical_hands_on';
    if (['classroom', 'theoretical_conceptual', 'theoretical', 'academic'].includes(rawLearn)) {
      learningMethod = 'classroom';
    } else if (['online', 'self_paced', 'digital'].includes(rawLearn)) {
      learningMethod = 'online';
    } else if (['apprenticeship', 'apprenticeship_on_job', 'on_the_job'].includes(rawLearn)) {
      learningMethod = 'apprenticeship';
    } else if (rawLearn === 'balanced') {
      learningMethod = 'balanced';
    }

    const relocRaw = String(
      submittedPref?.relocation ||
        submittedPref?.willingness_to_relocate ||
        studentProfile?.willingness_to_relocate ||
        'within_state'
    ).toLowerCase();
    const relocation =
      relocRaw === 'within_district' || relocRaw === 'local_district'
        ? 'within_district'
        : relocRaw === 'anywhere_in_india' || relocRaw === 'anywhere'
        ? 'anywhere_in_india'
        : 'within_state';

    const fastApiPayload = {
      user_id: userId,
      profile: {
        id: studentProfile?.id || userId,
        full_name: studentProfile?.full_name || 'Student',
        current_education_level: normEdu,
        educational_stream:
          submissionPayload?.education?.stream ||
          studentProfile?.educational_stream ||
          null,
        graduation_year: studentProfile?.graduation_year || null,
        preferred_language: lang || studentProfile?.preferred_language || 'en',
        state: studentProfile?.state || null,
        district: studentProfile?.district || null,
      },
      skills: mergedSkills,
      interests: mergedInterests,
      preferences: {
        preferred_work_environment: workEnv,
        willingness_to_relocate: relocation,
        preferred_learning_method: learningMethod,
        career_timing: submittedPref?.careerTiming || submittedPref?.career_timing || null,
        team_dynamic: submittedPref?.teamDynamic || submittedPref?.team_dynamic || null,
      },
      relevant_subjects:
        submissionPayload?.education?.relevantSubjects ||
        submissionPayload?.relevant_subjects ||
        [],
      certifications:
        submissionPayload?.education?.additionalCertifications ||
        submissionPayload?.certifications ||
        [],
      assessment_responses: responses.map((r: any) => ({
        question_id: r.question_id,
        selected_option_ids: r.selected_option_ids || [],
        rating_value: r.rating_value || null,
        text_response: r.text_response || null,
      })),
      language: lang || studentProfile?.preferred_language || 'en',
    };

    let recoItems: Array<{ career_id: string; match_score: number; match_reasons: string[] }> = [];

    // 2. Attempt proxy call to Python FastAPI Recommendation Service
    const recoServiceEndpoints = [
      `${env.RECOMMENDATION_SERVICE_URL}/api/v1/recommendations?limit=12`,
      `${env.RECOMMENDATION_SERVICE_URL}/api/v1/recommend?limit=12`,
    ];

    let fastApiSuccess = false;

    for (const endpoint of recoServiceEndpoints) {
      if (fastApiSuccess) break;
      try {
        logger.info(`Calling Python recommendation service proxy: ${endpoint}`);
        const response = await axios.post(endpoint, fastApiPayload, { timeout: 3000 });

        if (response.data && Array.isArray(response.data.recommendations) && response.data.recommendations.length > 0) {
          recoItems = response.data.recommendations.map((item: any) => ({
            career_id: item.career_id,
            match_score: Number(item.match_score),
            match_reasons: Array.isArray(item.reasons) ? item.reasons : (item.match_reasons || []),
          }));
          fastApiSuccess = true;
          logger.info(`Received ${recoItems.length} recommendations from FastAPI recommendation service.`);
        }
      } catch (err: any) {
        logger.warn(`FastAPI endpoint ${endpoint} call failed (${err.message}).`);
      }
    }

    if (!fastApiSuccess || recoItems.length === 0) {
      logger.info('Generating dynamic heuristic recommendations from verified catalog.');
      recoItems = await this.generateFallbackRecommendations(fastApiPayload, lang);
    }

    if (!isSupabaseReachable()) {
      const mapped = await this.mapRecommendationsFromCatalog(userId, recoItems, lang);
      devRecommendationsMemory.set(userId, mapped);
      return mapped;
    }

    // 3. Persist recommendations into public.career_recommendations table
    const client = token && !token.includes('dev') && !token.includes('mock')
      ? getUserClient(token)
      : getAdminClient();

    if (recoItems.length > 0) {
      try {
        // Clear previous recommendations for this user
        await client.from('career_recommendations').delete().eq('user_id', userId);

        const rowsToInsert = recoItems.map((item) => ({
          user_id: userId,
          career_id: item.career_id,
          match_score: item.match_score,
          match_reasons: item.match_reasons,
          status: 'active',
          generated_at: new Date().toISOString(),
        }));

        const { data, error } = await client
          .from('career_recommendations')
          .insert(rowsToInsert)
          .select(`
            id,
            user_id,
            career_id,
            match_score,
            match_reasons,
            status,
            generated_at,
            career:careers (
              id,
              category_id,
              slug,
              title,
              minimum_education,
              estimated_salary_range,
              training_duration,
              growth_demand,
              is_active,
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
                description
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
            )
          `);

        if (!error && data && data.length > 0) {
          const formatted = (data || []).map((row: any) => this.formatRecommendationRow(row, lang));
          devRecommendationsMemory.set(userId, formatted);
          return formatted;
        }
      } catch (err: any) {
        if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
        logger.warn('Failed saving career recommendations to Supabase:', err.message);
      }
    }

    const mapped = await this.mapRecommendationsFromCatalog(userId, recoItems, lang);
    devRecommendationsMemory.set(userId, mapped);
    return mapped;
  }

  /**
   * Helper to normalize education level string
   */
  private normalizeEduLevel(raw?: string | null): string {
    if (!raw) return '10th_standard';
    const clean = raw.toLowerCase().replace(/-/g, '_').replace(/ /g, '_');
    if (clean.includes('below')) return 'below_10th';
    if (clean.includes('10th') || clean.includes('matric')) return '10th_standard';
    if (clean.includes('12th') || clean.includes('inter')) return '12th_standard';
    if (clean.includes('iti') || clean.includes('vocational')) return 'vocational_iti';
    if (clean.includes('diploma') || clean.includes('polytechnic')) return 'diploma';
    if (clean.includes('degree') || clean.includes('bachelor') || clean.includes('graduate')) return 'bachelors';
    if (clean.includes('master') || clean.includes('post')) return 'masters';
    return '10th_standard';
  }

  /**
   * Direct proxy: forwards a raw recommendation payload to the FastAPI recommendation service
   */
  async proxyRecommendations(payload: any) {
    try {
      const response = await axios.post(
        `${env.RECOMMENDATION_SERVICE_URL}/api/v1/recommendations?limit=12`,
        payload,
        { timeout: 3500 }
      );
      return response.data;
    } catch (err: any) {
      logger.warn(`FastAPI proxy error: ${err.message}. Generating heuristic response.`);
      const fallbackItems = await this.generateFallbackRecommendations(payload);
      return {
        user_id: payload.user_id || 'guest',
        recommendations: fallbackItems,
        total_evaluated_careers: fallbackItems.length,
        weights_used: { interest: 0.4, skill: 0.3, education: 0.2, preference: 0.1 },
        is_fallback: true,
      };
    }
  }

  /**
   * Check connection health of FastAPI recommendation service
   */
  async checkHealth() {
    try {
      const response = await axios.get(`${env.RECOMMENDATION_SERVICE_URL}/api/v1/health`, { timeout: 3000 });
      return {
        service: 'FastAPI Recommendation Service',
        status: 'connected',
        url: env.RECOMMENDATION_SERVICE_URL,
        response: response.data,
      };
    } catch (err: any) {
      return {
        service: 'FastAPI Recommendation Service',
        status: 'offline_or_unreachable',
        url: env.RECOMMENDATION_SERVICE_URL,
        error: err.message,
      };
    }
  }

  /**
   * Get student's computed recommendations with localized career details
   */
  async getUserRecommendations(
    userId: string,
    lang: LanguageCode = 'en',
    token?: string
  ): Promise<CareerRecommendation[]> {
    const cached = devRecommendationsMemory.get(userId);

    if (isSupabaseReachable()) {
      const client = token && !token.includes('dev') && !token.includes('mock')
        ? getUserClient(token)
        : getAdminClient();

      try {
        const { data, error } = await client
          .from('career_recommendations')
          .select(`
            id,
            user_id,
            career_id,
            match_score,
            match_reasons,
            status,
            generated_at,
            career:careers (
              id,
              category_id,
              slug,
              title,
              minimum_education,
              estimated_salary_range,
              training_duration,
              growth_demand,
              is_active,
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
                description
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
            )
          `)
          .eq('user_id', userId)
          .order('match_score', { ascending: false });

        if (error && isSupabaseNetworkError(error)) {
          markSupabaseUnreachable();
        } else if (!error && data && data.length > 0) {
          return (data || []).map((row: any) => this.formatRecommendationRow(row, lang));
        }
      } catch (e: any) {
        if (isSupabaseNetworkError(e)) markSupabaseUnreachable();
        logger.warn('Error fetching recommendations from Supabase:', e.message);
      }
    }

    if (cached && cached.length > 0) {
      return cached;
    }

    // Only synthesize dynamic recommendations if this user has actually submitted assessment data or skills/interests
    try {
      const [profileData, responses] = await Promise.all([
        profileService.getProfile(userId, token),
        assessmentService.getUserResponses(userId, token),
      ]);
      const hasInputs =
        responses.length > 0 ||
        (profileData?.skills?.length || 0) > 0 ||
        (profileData?.interests?.length || 0) > 0;
      if (hasInputs) {
        return await this.generateRecommendations(userId, token, undefined, lang);
      }
    } catch (e: any) {
      logger.warn('Could not synthesize recommendations from profile:', e.message);
    }

    return [];
  }

  private formatRecommendationRow(row: any, lang: LanguageCode = 'en'): CareerRecommendation {
    const c = Array.isArray(row.career) ? row.career[0] : row.career;
    if (!c) return row;

    const targetTrans =
      c.translations?.find((t: any) => t.language_code === lang) ||
      c.translations?.find((t: any) => t.language_code === 'en') ||
      {};

    const cat = Array.isArray(c.category) ? c.category[0] : c.category;
    const catName =
      (lang === 'hi' && cat?.name_hi) ||
      (lang === 'te' && cat?.name_te) ||
      cat?.name;

    const formattedSkills = (c.career_skills || [])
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
      user_id: row.user_id,
      career_id: row.career_id,
      match_score: Number(row.match_score),
      match_reasons: row.match_reasons || [],
      status: row.status,
      generated_at: row.generated_at,
      career: {
        id: c.id,
        category_id: c.category_id,
        slug: c.slug,
        title: targetTrans.title || c.title,
        minimum_education: c.minimum_education,
        estimated_salary_range: c.estimated_salary_range,
        training_duration: c.training_duration,
        growth_demand: c.growth_demand,
        is_active: c.is_active,
        category: cat ? { ...cat, name: catName } : undefined,
        translation: {
          title: targetTrans.title || c.title,
          description: targetTrans.description || '',
          language_code: lang,
        },
        skills: formattedSkills,
      },
    } as CareerRecommendation;
  }

  /**
   * Standardized education hierarchy rank parser
   */
  private getEducationRank(eduLevel?: string | null): number {
    if (!eduLevel) return 1;
    const clean = eduLevel.trim().toLowerCase().replace(/-/g, '_').replace(/ /g, '_');
    const hierarchy: Record<string, number> = {
      below_10th: 0,
      '10th_standard': 1,
      '10th': 1,
      matriculation: 1,
      vocational_iti: 2,
      iti: 2,
      '12th_standard': 2,
      '12th': 2,
      intermediate: 2,
      diploma: 3,
      polytechnic: 3,
      degree: 4,
      bachelors: 4,
      bachelors_degree: 4,
      graduate: 4,
      masters: 5,
      masters_degree: 5,
      postgraduate: 5,
    };
    if (hierarchy[clean] !== undefined) return hierarchy[clean];
    if (clean.includes('below')) return 0;
    if (clean.includes('10th') || clean.includes('matric') || clean.includes('8th')) return 1;
    if (clean.includes('12th') || clean.includes('iti') || clean.includes('vocational') || clean.includes('inter')) return 2;
    if (clean.includes('diploma') || clean.includes('polytechnic')) return 3;
    if (clean.includes('degree') || clean.includes('bachelor') || clean.includes('graduate')) return 4;
    if (clean.includes('master') || clean.includes('postgraduate')) return 5;
    return 1;
  }

  private async fetchDbCatalog() {
    if (!isSupabaseReachable()) return [];
    try {
      const client = getAdminClient();
      const { data, error } = await client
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
          category:career_categories (
            id,
            code,
            name,
            name_hi,
            name_te,
            icon_name,
            display_order
          ),
          translations:career_translations (
            language_code,
            title,
            description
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
        `)
        .eq('is_active', true);

      if (error || !data) {
        if (error && isSupabaseNetworkError(error)) markSupabaseUnreachable();
        return [];
      }
      return data;
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      return [];
    }
  }

  /**
   * Intelligent Heuristic Fallback Engine with Strict Eligibility & Multi-Factor Scoring
   * Scores all active DB/seed careers: Score = 0.40 * Interest + 0.30 * Skill + 0.20 * Education + 0.10 * Preference
   */
  private async generateFallbackRecommendations(
    payload: any,
    _lang: LanguageCode = 'en'
  ): Promise<Array<{ career_id: string; match_score: number; match_reasons: string[] }>> {
    logger.info('Executing dynamic fallback recommendation algorithm across full 44-career catalog');

    const studentEduLevel = payload.profile?.current_education_level || '10th_standard';
    const studentRank = this.getEducationRank(studentEduLevel);

    const studentSkills: string[] = (payload.skills || [])
      .map((s: any) =>
        typeof s === 'string' ? s.toLowerCase().trim() : (s.name || s.skill?.name || '').toLowerCase().trim()
      )
      .filter(Boolean);

    const studentInterests: string[] = (payload.interests || [])
      .map((i: any) =>
        typeof i === 'string'
          ? i.toLowerCase().trim()
          : (i.code || i.name || i.interest?.code || i.interest?.name || '').toLowerCase().trim()
      )
      .filter(Boolean);

    const prefEnvRaw = String(payload.preferences?.preferred_work_environment || 'field_practical').toLowerCase();
    const prefEnv = ['office_desk', 'remote_desk', 'desk', 'office'].includes(prefEnvRaw)
      ? 'office_desk'
      : ['hybrid', 'balanced'].includes(prefEnvRaw)
      ? 'hybrid'
      : 'field_practical';
    const prefReloc = payload.preferences?.willingness_to_relocate || 'within_state';

    const interestKeywordsByCategory: Record<string, string[]> = {
      renewable_energy: ['renewable_energy', 'engineering', 'solar', 'electrical', 'electronics', 'technology', 'green'],
      modern_agriculture: ['agriculture', 'modern_agriculture', 'farming', 'soil', 'science', 'rural', 'drone'],
      automotive: ['automotive', 'engineering', 'electronics', 'ev', 'vehicle', 'technology', 'trades', 'practical'],
      healthcare: ['healthcare', 'health', 'science', 'social_work', 'medical', 'nursing', 'pharmacy'],
      digital_services: ['digital_services', 'technology', 'entrepreneurship', 'social_work', 'computers', 'government_services'],
      technical: ['technical', 'technology', 'programming', 'coding', 'software', 'electronics', 'mathematics'],
      business: ['business', 'finance', 'entrepreneurship', 'marketing', 'accounting', 'retail', 'commerce'],
      government_services: ['government_services', 'government', 'social_work', 'public', 'postal', 'community', 'panchayat'],
      education: ['education', 'teaching', 'training', 'social_work', 'creativity', 'communication'],
      trades: ['trades', 'engineering', 'electrical', 'electronics', 'practical', 'plumbing', 'machining', 'repair', 'hvac'],
      design_media: ['design', 'design_media', 'creativity', 'media', 'graphic', 'video', 'apparel', 'tailoring', 'fashion'],
      logistics_supply: ['logistics', 'logistics_supply', 'supply', 'warehouse', 'inventory', 'fleet', 'delivery', 'transport'],
    };

    const deskCategories = new Set(['technical', 'business', 'education', 'government_services', 'digital_services', 'design_media']);
    const dbRows = await this.fetchDbCatalog();

    const dedupSeed = new Map<string, any>();
    for (const c of CAREERS_DATA) dedupSeed.set(c.id, c);

    const catalog =
      dbRows.length > 0
        ? dbRows.map((row: any) => {
            const cat = Array.isArray(row.category) ? row.category[0] : row.category;
            const catCode = cat?.code || 'trades';
            const minRank = this.getEducationRank(row.minimum_education);
            const skills = (row.career_skills || [])
              .map((cs: any) => cs.skills?.name?.toLowerCase().trim())
              .filter(Boolean);
            const titleTokens = (row.title || '')
              .toLowerCase()
              .split(/[^a-z0-9]+/)
              .filter((w: string) => w.length > 2);
            return {
              id: row.id,
              title: row.title,
              min_rank: minRank,
              category: catCode,
              interests: Array.from(new Set([...(interestKeywordsByCategory[catCode] || [catCode]), ...titleTokens])),
              skills,
              work_env: deskCategories.has(catCode) ? 'office_desk' : 'field_practical',
              schemes: 'PMKVY 4.0 / Skill India / NAPS 2.0',
            };
          })
        : Array.from(dedupSeed.values()).map((c) => {
            const cat = MASTER_CATEGORIES.find((m) => m.id === c.category_id);
            const catCode = cat?.code || 'trades';
            const resolvedSkills = (c.skills || []).map((sk: any) => {
              const mapped = LEGACY_CAREER_SKILL_NAME_MAP[sk.skill_id];
              const mObj = (mapped && MASTER_SKILLS.find((m) => m.name.toLowerCase() === mapped.toLowerCase())) ||
                MASTER_SKILLS.find((m) => m.id === sk.skill_id);
              return (mObj?.name || mapped || '').toLowerCase();
            }).filter(Boolean);
            const titleTokens = (c.title || '').toLowerCase().split(/[^a-z0-9]+/).filter((w: string) => w.length > 2);
            return {
              id: c.id,
              title: c.title,
              min_rank: this.getEducationRank(c.minimum_education),
              category: catCode,
              interests: Array.from(new Set([...(interestKeywordsByCategory[catCode] || [catCode]), ...titleTokens])),
              skills: resolvedSkills,
              work_env: deskCategories.has(catCode) ? 'office_desk' : 'field_practical',
              schemes: 'PMKVY 4.0 / NAPS 2.0',
            };
          });

    const scoredCandidates: Array<{ career_id: string; match_score: number; match_reasons: string[] }> = [];

    for (const item of catalog) {
      // Strict educational eligibility barrier (no relaxing min_rank - 1)
      if (studentRank < item.min_rank) {
        continue;
      }

      const eduDiff = studentRank - item.min_rank;
      const eduScore = Math.min(100.0, 88.0 + eduDiff * 3.0);

      let matchedInterestsCount = 0;
      if (studentInterests.length > 0) {
        studentInterests.forEach((interest) => {
          const tokens = interest.split(/[\s_&]+/).filter((t) => t.length > 2);
          if (
            item.interests.some((ci: string) => ci.includes(interest) || interest.includes(ci) || tokens.some((tk) => ci.includes(tk)))
          ) {
            matchedInterestsCount++;
          }
        });
      }
      const interestScore =
        studentInterests.length === 0
          ? 65.0
          : matchedInterestsCount > 0
          ? Math.min(100.0, 75.0 + (matchedInterestsCount / Math.max(1, studentInterests.length)) * 25.0)
          : 25.0;

      let matchedSkillsCount = 0;
      if (studentSkills.length > 0) {
        studentSkills.forEach((skill) => {
          const sTokens = skill.split(/[\s_&]+/).filter((t) => t.length > 2);
          if (
            item.skills.some((cs: string) => cs.includes(skill) || skill.includes(cs) || sTokens.some((tk) => cs.includes(tk)))
          ) {
            matchedSkillsCount++;
          }
        });
      }
      const skillScore =
        studentSkills.length === 0
          ? 55.0
          : matchedSkillsCount > 0
          ? Math.min(100.0, 62.0 + (matchedSkillsCount / Math.max(1, item.skills.length)) * 38.0)
          : 40.0;

      let prefScore = prefEnv === 'hybrid' ? 85.0 : 50.0;
      if (prefEnv === item.work_env) prefScore = 95.0;
      if (prefReloc === 'within_district' && item.work_env === 'field_practical') prefScore = Math.min(100.0, prefScore + 10.0);

      const finalScore = Number(
        (0.40 * interestScore + 0.30 * skillScore + 0.20 * eduScore + 0.10 * prefScore).toFixed(1)
      );

      const reasons: string[] = [];
      if (matchedInterestsCount > 0) {
        reasons.push(`Strong alignment with your interest in ${item.category.replace(/_/g, ' ')}`);
      } else {
        reasons.push(`High regional demand in ${item.category.replace(/_/g, ' ')}`);
      }
      reasons.push(`Fully eligible with your ${studentEduLevel.replace(/_/g, ' ')} qualification`);
      if (item.schemes) {
        reasons.push(`Supported by official initiative: ${item.schemes}`);
      }

      scoredCandidates.push({
        career_id: item.id,
        match_score: finalScore,
        match_reasons: reasons,
      });
    }

    scoredCandidates.sort((a, b) => b.match_score - a.match_score);
    return scoredCandidates.slice(0, 12);
  }

  /**
   * Builds rich CareerRecommendation objects from DB catalog or seed fallback
   */
  private async mapRecommendationsFromCatalog(
    userId: string,
    recoItems: Array<{ career_id: string; match_score: number; match_reasons: string[] }>,
    lang: LanguageCode = 'en'
  ): Promise<CareerRecommendation[]> {
    const dbRows = await this.fetchDbCatalog();
    const dbById = new Map<string, any>();
    for (const r of dbRows) {
      dbById.set(r.id, r);
    }

    return recoItems.map((item, index) => {
      const dbRow = dbById.get(item.career_id);
      if (dbRow) {
        return this.formatRecommendationRow(
          {
            id: `reco-dyn-${index + 1}`,
            user_id: userId,
            career_id: item.career_id,
            match_score: item.match_score,
            match_reasons: item.match_reasons,
            status: 'active',
            generated_at: new Date().toISOString(),
            career: dbRow,
          },
          lang
        );
      }

      const c = CAREERS_DATA.find((c) => c.id === item.career_id) || CAREERS_DATA[0];
      const cat = MASTER_CATEGORIES.find((m) => m.id === c.category_id);
      const trans = c.translations?.[lang] || c.translations?.en;
      const title = trans?.title || c.title;
      const desc = trans?.description || '';

      return {
        id: `reco-dyn-${index + 1}`,
        user_id: userId,
        career_id: c.id,
        match_score: item.match_score,
        match_reasons: item.match_reasons,
        status: 'active',
        generated_at: new Date().toISOString(),
        career: {
          id: c.id,
          category_id: c.category_id,
          slug: c.slug,
          title,
          minimum_education: c.minimum_education,
          estimated_salary_range: c.estimated_salary_range,
          training_duration: c.training_duration,
          growth_demand: c.growth_demand,
          is_active: true,
          created_at: new Date().toISOString(),
          category: {
            id: cat?.id || c.category_id,
            code: cat?.code || c.slug,
            name: (lang === 'hi' && cat?.name_hi) || (lang === 'te' && cat?.name_te) || cat?.name || 'Vocational Domain',
            icon_name: cat?.icon_name || 'Briefcase',
            display_order: cat?.display_order || index + 1,
          },
          translation: {
            title,
            description: desc,
            language_code: lang,
          },
        },
      } as CareerRecommendation;
    });
  }
}

export const recommendationService = new RecommendationService();
