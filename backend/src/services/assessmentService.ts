import {
  getAdminClient,
  getUserClient,
  isSupabaseReachable,
  markSupabaseUnreachable,
  isSupabaseNetworkError,
} from '../config/supabase';
import { AssessmentQuestion, AssessmentOption, AssessmentResponse, LanguageCode } from '../types';
import { ASSESSMENT_QUESTIONS_DATA } from '../data/assessmentQuestionsData';
import { logger } from '../utils/logger';

// In-memory fallback draft storage for development/sandbox testing
const devDraftsMemory = new Map<string, any[]>();

export class AssessmentService {
  /**
   * Get all assessment questions localized in English, Telugu, or Hindi.
   * Loads directly from database tables assessment_questions and assessment_options.
   */
  async getQuestions(section?: string, lang: LanguageCode = 'en'): Promise<AssessmentQuestion[]> {
    if (isSupabaseReachable()) {
      try {
        const client = getAdminClient();
        let query = client
          .from('assessment_questions')
          .select(`
            id,
            section,
            question_key,
            question_text,
            question_text_hi,
            question_text_te,
            question_type,
            display_order,
            options:assessment_options (
              id,
              question_id,
              option_key,
              option_text,
              option_text_hi,
              option_text_te,
              subtext,
              display_order
            )
          `)
          .order('display_order', { ascending: true });

        if (section) {
          query = query.eq('section', section);
        }

        const { data, error } = await query;

        if (error) {
          if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        } else if (data && data.length > 0) {
          return data.map((q: any) => {
            let localizedQuestion = q.question_text;
            if (lang === 'hi' && q.question_text_hi) localizedQuestion = q.question_text_hi;
            if (lang === 'te' && q.question_text_te) localizedQuestion = q.question_text_te;

            const localizedOptions = (q.options || [])
              .sort((a: any, b: any) => a.display_order - b.display_order)
              .map((opt: any) => {
                let localizedOptionText = opt.option_text;
                if (lang === 'hi' && opt.option_text_hi) localizedOptionText = opt.option_text_hi;
                if (lang === 'te' && opt.option_text_te) localizedOptionText = opt.option_text_te;

                return {
                  id: opt.id,
                  question_id: opt.question_id,
                  option_key: opt.option_key,
                  option_text: localizedOptionText,
                  subtext: opt.subtext,
                  display_order: opt.display_order,
                } as AssessmentOption;
              });

            return {
              id: q.id,
              section: q.section,
              question_key: q.question_key,
              question_text: localizedQuestion,
              question_type: q.question_type,
              display_order: q.display_order,
              options: localizedOptions,
            } as AssessmentQuestion;
          });
        }
      } catch (err: any) {
        if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
        logger.warn('Failed querying assessment questions from database, using cached catalog', err);
      }
    }

    // Fallback to static master taxonomy questions
    return this.getMockQuestions(section, lang);
  }

  /**
   * Submit or update assessment responses for a student.
   * Persists to assessment_responses table.
   */
  async submitResponses(
    userId: string,
    responses: Array<{
      question_id: string;
      selected_option_ids: string[];
      rating_value?: string | null;
      text_response?: string | null;
    }>,
    token?: string
  ) {
    devDraftsMemory.set(userId, responses);

    if (!isSupabaseReachable()) {
      return { count: responses.length, submitted_at: new Date().toISOString() };
    }

    try {
      const client = token && !token.includes('dev') && !token.includes('mock')
        ? getUserClient(token)
        : getAdminClient();

      const records = responses.map((r) => ({
        user_id: userId,
        question_id: r.question_id,
        selected_option_ids: r.selected_option_ids,
        rating_value: r.rating_value || null,
        text_response: r.text_response || null,
        updated_at: new Date().toISOString(),
      }));

      const questionIds = responses.map((r) => r.question_id);
      if (questionIds.length > 0) {
        await client
          .from('assessment_responses')
          .delete()
          .eq('user_id', userId)
          .in('question_id', questionIds);
      }

      const { data, error } = await client
        .from('assessment_responses')
        .insert(records)
        .select();

      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
        logger.warn('Error inserting assessment responses into Supabase, keeping in memory:', error.message);
        return { count: responses.length, responses };
      }

      devDraftsMemory.set(userId, data || responses);
      return {
        count: data?.length || responses.length,
        responses: data as AssessmentResponse[],
      };
    } catch (err: any) {
      if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
      logger.warn('Failed syncing assessment responses to Supabase:', err.message);
      return { count: responses.length, responses };
    }
  }

  /**
   * Get user's existing assessment responses from assessment_responses table.
   */
  async getUserResponses(userId: string, token?: string): Promise<AssessmentResponse[]> {
    if (!isSupabaseReachable()) {
      return (devDraftsMemory.get(userId) || []) as AssessmentResponse[];
    }

    try {
      const client = token && !token.includes('dev') && !token.includes('mock')
        ? getUserClient(token)
        : getAdminClient();

      const { data, error } = await client
        .from('assessment_responses')
        .select(`
          id,
          user_id,
          question_id,
          selected_option_ids,
          rating_value,
          text_response,
          created_at,
          updated_at,
          question:assessment_questions (
            section,
            question_key,
            question_text
          )
        `)
        .eq('user_id', userId);

      if (error) {
        if (isSupabaseNetworkError(error)) markSupabaseUnreachable();
      } else if (data && data.length > 0) {
        return data as AssessmentResponse[];
      }
    } catch (e: any) {
      if (isSupabaseNetworkError(e)) markSupabaseUnreachable();
      logger.warn('Error fetching assessment responses from Supabase:', e.message);
    }

    return (devDraftsMemory.get(userId) || []) as AssessmentResponse[];
  }

  /**
   * Draft resumption: returns student's in-progress assessment draft state,
   * count of answered questions, total questions, and resumption metadata.
   */
  async getDraft(userId: string, token?: string) {
    const responses = await this.getUserResponses(userId, token);
    const questions = await this.getQuestions();
    const totalQuestions = questions.length;
    const answeredCount = responses.length;
    const completionPercentage = totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0;

    return {
      user_id: userId,
      has_draft: answeredCount > 0,
      can_resume: answeredCount > 0 && answeredCount < totalQuestions,
      is_completed: answeredCount >= totalQuestions && totalQuestions > 0,
      answered_count: answeredCount,
      total_questions: totalQuestions,
      completion_percentage: completionPercentage,
      responses,
      last_updated: responses[0]?.created_at || new Date().toISOString(),
    };
  }

  /**
   * Save intermediate assessment draft state
   */
  async saveDraft(
    userId: string,
    responses: Array<{
      question_id: string;
      selected_option_ids: string[];
      rating_value?: string | null;
      text_response?: string | null;
    }>,
    currentStep = 1,
    token?: string
  ) {
    if (responses.length > 0) {
      await this.submitResponses(userId, responses, token);
    }
    return {
      status: 'draft_saved',
      current_step: currentStep,
      saved_responses_count: responses.length,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Clear all assessment responses & generated recommendations for a student (reset assessment)
   */
  async clearResponses(userId: string, _token?: string) {
    devDraftsMemory.delete(userId);
    try {
      const { recommendationService } = await import('./recommendationService');
      recommendationService.clearUserMemory(userId);
    } catch {
      // Ignore if recommendationService is not yet initialized
    }

    if (isSupabaseReachable()) {
      try {
        const client = getAdminClient();
        await Promise.all([
          client.from('assessment_responses').delete().eq('user_id', userId),
          client.from('career_recommendations').delete().eq('user_id', userId),
        ]);
      } catch (err: any) {
        if (isSupabaseNetworkError(err)) markSupabaseUnreachable();
        logger.warn('Error clearing Supabase assessment/recommendation records:', err.message);
      }
    }

    return { cleared: true, message: 'Assessment responses and recommendations cleared successfully' };
  }

  /**
   * Development / Offline fallback catalog matching master seed
   */
  private getMockQuestions(section?: string, lang: LanguageCode = 'en'): AssessmentQuestion[] {
    const list = ASSESSMENT_QUESTIONS_DATA.map((q) => {
      let localizedQuestion = q.question_text;
      if (lang === 'hi' && q.question_text_hi) localizedQuestion = q.question_text_hi;
      if (lang === 'te' && q.question_text_te) localizedQuestion = q.question_text_te;

      const localizedOptions = q.options.map((opt) => {
        let localizedOptionText = opt.option_text;
        if (lang === 'hi' && opt.option_text_hi) localizedOptionText = opt.option_text_hi;
        if (lang === 'te' && opt.option_text_te) localizedOptionText = opt.option_text_te;

        return {
          id: opt.id,
          question_id: q.id,
          option_key: opt.option_key,
          option_text: localizedOptionText,
          subtext: opt.subtext,
          display_order: opt.display_order,
        } as AssessmentOption;
      });

      return {
        id: q.id,
        section: q.section,
        question_key: q.question_key,
        question_text: localizedQuestion,
        question_type: q.question_type,
        display_order: q.display_order,
        options: localizedOptions,
      } as AssessmentQuestion;
    });

    if (section) {
      return list.filter((q) => q.section === section);
    }
    return list;
  }
}

export const assessmentService = new AssessmentService();
