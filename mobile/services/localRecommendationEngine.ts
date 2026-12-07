import {
  FALLBACK_CAREERS_RAW,
  FALLBACK_CATEGORIES,
  FALLBACK_OPPORTUNITIES_RAW,
  FALLBACK_PORTALS_RAW,
  FALLBACK_ROADMAPS_RAW,
} from '@/constants/fallbackCatalog';
import type {
  ApiCareer,
  ApiCareerCategory,
  ApiJobPortal,
  ApiOpportunity,
  ApiRecommendation,
  ApiRoadmap,
} from './api';

const LEGACY_CAREER_ID_MAP: Record<string, string> = {
  'c-1': 'a1000000-0000-0000-0000-000000000001',
  'solar-technician': 'a1000000-0000-0000-0000-000000000001',
  'solar-pv-technician': 'a1000000-0000-0000-0000-000000000001',
  'c-2': 'a1000000-0000-0000-0000-000000000006',
  'junior-web-developer': 'a1000000-0000-0000-0000-000000000006',
  'frontend-developer': 'a1000000-0000-0000-0000-000000000006',
  'c-3': 'a1000000-0000-0000-0000-000000000023',
  'agriculture-extension-worker': 'a1000000-0000-0000-0000-000000000023',
};

const INTEREST_KEYWORDS_BY_CATEGORY: Record<string, string[]> = {
  renewable_energy: ['engineering', 'renewable_energy', 'solar', 'electrical', 'electronics', 'technology', 'green'],
  modern_agriculture: ['agriculture', 'modern_agriculture', 'farming', 'soil', 'rural', 'drone'],
  automotive: ['engineering', 'automotive', 'ev', 'vehicle', 'mechanics', 'trades'],
  healthcare: ['healthcare', 'medical', 'health', 'nursing', 'pharmacy', 'clinical', 'patient'],
  digital_services: ['technology', 'digital_services', 'business', 'government_services', 'csc', 'computer'],
  technical: ['technology', 'technical', 'programming', 'coding', 'software', 'web', 'data', 'it'],
  business: ['business', 'finance', 'accounting', 'tally', 'banking', 'retail', 'commerce', 'marketing'],
  government_services: ['government_services', 'government', 'public', 'panchayat', 'postal', 'civic'],
  education: ['education', 'teaching', 'training', 'trainer', 'mentoring'],
  trades: ['engineering', 'trades', 'electrical', 'electronics', 'repair', 'plumbing', 'hvac', 'cnc', 'machining'],
  design_media: ['design', 'design_media', 'creativity', 'media', 'graphic', 'video', 'apparel', 'tailoring', 'fashion'],
  logistics_supply: ['logistics', 'logistics_supply', 'supply', 'warehouse', 'inventory', 'fleet', 'delivery', 'transport'],
};

const DESK_CATEGORIES = new Set([
  'technical',
  'business',
  'education',
  'government_services',
  'digital_services',
  'design_media',
]);

const SKILL_SYNONYMS: Record<string, string[]> = {
  programming: ['html', 'css', 'javascript', 'python', 'software', 'coding', 'computer', 'web', 'data', 'it'],
  mathematics: ['tally', 'gst', 'accounting', 'financial', 'budgeting', 'inventory', 'measurement', 'data'],
  analytical_thinking: ['diagnostics', 'troubleshooting', 'testing', 'analysis', 'audit', 'quality', 'data'],
  creativity: ['graphic', 'video', 'editing', 'design', 'pattern', 'sewing', 'content', 'layout', 'fashion'],
  communication: ['customer', 'counseling', 'teaching', 'community', 'hospitality', 'sales', 'documentation'],
  problem_solving: ['repair', 'diagnostics', 'troubleshooting', 'installation', 'maintenance', 'fault'],
  leadership: ['supervision', 'management', 'coordination', 'planning', 'governance', 'mentoring', 'enterprise'],
};

export function resolveFallbackCareerId(careerId: string): string {
  const key = (careerId || '').trim().toLowerCase();
  if (LEGACY_CAREER_ID_MAP[key]) return LEGACY_CAREER_ID_MAP[key];
  const found = (FALLBACK_CAREERS_RAW as any[]).find(
    (c) => c.id.toLowerCase() === key || c.slug.toLowerCase() === key
  );
  return found ? found.id : careerId;
}

export function getFallbackCategoriesFromCatalog(lang = 'en'): ApiCareerCategory[] {
  return (FALLBACK_CATEGORIES as any[]).map((c) => ({
    id: c.id,
    code: c.code,
    name: (lang === 'hi' && c.name_hi) || (lang === 'te' && c.name_te) || c.name,
    icon_name: c.icon_name,
    display_order: c.display_order,
  }));
}

function mapRawCareer(row: any, lang = 'en'): ApiCareer {
  const tr = row.translations?.[lang] || row.translations?.en || { title: row.title, description: '' };
  const cat = row.category
    ? {
        id: row.category.id,
        code: row.category.code,
        name:
          (lang === 'hi' && row.category.name_hi) ||
          (lang === 'te' && row.category.name_te) ||
          row.category.name,
        icon_name: row.category.icon_name,
      }
    : undefined;

  return {
    id: row.id,
    slug: row.slug,
    title: tr.title || row.title,
    minimum_education: row.minimum_education,
    estimated_salary_range: row.estimated_salary_range,
    training_duration: row.training_duration,
    growth_demand: row.growth_demand || 'high',
    is_active: true,
    category: cat,
    translation: {
      title: tr.title || row.title,
      description: tr.description || '',
      job_responsibilities: tr.job_responsibilities || '',
      pathway_summary: tr.pathway_summary || '',
    },
    skills: (row.skills || []).map((s: any) => ({
      skill_id: s.skill_id,
      importance: s.importance || 'required',
      name: (lang === 'hi' && s.name_hi) || (lang === 'te' && s.name_te) || s.name || '',
      category: s.category || 'technical',
      description: s.description || '',
    })),
    resources: (row.resources || []).map((r: any) => ({
      id: r.id,
      title: (lang === 'hi' && r.title_hi) || (lang === 'te' && r.title_te) || r.title,
      resource_type: r.resource_type,
      provider_name: r.provider_name,
      url: r.url,
      is_free: r.is_free,
    })),
  };
}

export function getFallbackCareersFromCatalog(
  lang = 'en',
  categoryId?: string,
  search?: string,
  categoryCode?: string
): ApiCareer[] {
  let list = (FALLBACK_CAREERS_RAW as any[]).slice();

  if (categoryId && categoryId !== 'All' && categoryId !== 'all') {
    list = list.filter((c) => c.category?.id === categoryId);
  }
  if (categoryCode && categoryCode !== 'All' && categoryCode !== 'all') {
    list = list.filter((c) => c.category?.code === categoryCode);
  }
  if (search && search.trim()) {
    const q = search.trim().toLowerCase();
    list = list.filter((c) => {
      const tr = c.translations?.[lang] || c.translations?.en;
      return (
        c.title.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        (tr?.title || '').toLowerCase().includes(q) ||
        (tr?.description || '').toLowerCase().includes(q)
      );
    });
  }

  return list.map((c) => mapRawCareer(c, lang));
}

export function getFallbackCareerByIdFromCatalog(careerId: string, lang = 'en'): ApiCareer | null {
  const resolvedId = resolveFallbackCareerId(careerId);
  const found = (FALLBACK_CAREERS_RAW as any[]).find(
    (c) => c.id === resolvedId || c.slug === resolvedId || c.id === careerId || c.slug === careerId
  );
  return found ? mapRawCareer(found, lang) : null;
}

export function getFallbackRoadmapFromCatalog(careerId: string, lang = 'en'): ApiRoadmap {
  const resolvedId = resolveFallbackCareerId(careerId);
  const rawRm =
    (FALLBACK_ROADMAPS_RAW as any[]).find((r) => r.career_id === resolvedId || r.id === resolvedId) ||
    (FALLBACK_ROADMAPS_RAW as any[])[0];
  const rawCareer = (FALLBACK_CAREERS_RAW as any[]).find((c) => c.id === rawRm.career_id);
  const careerTitle =
    rawCareer?.translations?.[lang]?.title || rawCareer?.translations?.en?.title || rawRm.title;

  return {
    id: rawRm.id,
    career_id: rawRm.career_id,
    title: lang === 'en' ? rawRm.title : `${careerTitle} Roadmap`,
    total_stages: rawRm.total_stages || rawRm.steps?.length || 4,
    estimated_duration: rawRm.estimated_duration || '6 Months',
    steps: (rawRm.steps || []).map((st: any, idx: number) => ({
      id: st.id,
      roadmap_id: rawRm.id,
      step_number: st.step_number || idx + 1,
      title: (lang === 'hi' && st.title_hi) || (lang === 'te' && st.title_te) || st.title,
      description:
        (lang === 'hi' && st.description_hi) || (lang === 'te' && st.description_te) || st.description,
      learning_objectives: Array.isArray(st.learning_objectives) ? st.learning_objectives : [],
      estimated_duration: st.estimated_duration || '4 Weeks',
      resource_links: Array.isArray(st.resource_links) ? st.resource_links : [],
      action_cta: st.action_cta || 'Start Milestone',
      schemes_applicable: Array.isArray(st.schemes_applicable) ? st.schemes_applicable : ['PMKVY 4.0'],
      user_progress: {
        status: idx === 0 ? 'in_progress' : 'not_started',
      },
    })),
  };
}

export function getFallbackOpportunitiesFromCatalog(category?: string, lang = 'en'): ApiOpportunity[] {
  const mapped: ApiOpportunity[] = (FALLBACK_OPPORTUNITIES_RAW as any[]).map((o) => ({
    id: o.id,
    title: (lang === 'hi' && o.title_hi) || (lang === 'te' && o.title_te) || o.title,
    ministry_or_agency: o.ministry_or_agency,
    category: o.category,
    financial_benefit: o.financial_benefit,
    eligibility_criteria: o.eligibility_criteria,
    portal_url: o.portal_url,
    deadline_notice: o.deadline_notice,
    is_active: o.is_active !== false,
  }));

  if (category && category !== 'All' && category !== 'all') {
    return mapped.filter((o) => o.category === category.toLowerCase());
  }
  return mapped;
}

export function getFallbackPortalsFromCatalog(portalType?: string, lang = 'en'): ApiJobPortal[] {
  const mapped: ApiJobPortal[] = (FALLBACK_PORTALS_RAW as any[]).map((p) => ({
    id: p.id,
    name: p.name,
    url: p.url,
    portal_type: p.portal_type,
    description:
      (lang === 'hi' && p.description_hi) || (lang === 'te' && p.description_te) || p.description,
    target_users: p.target_users,
    opportunity_categories: Array.isArray(p.opportunity_categories) ? p.opportunity_categories : [],
    geographic_coverage: p.geographic_coverage || 'Pan-India',
    application_method: p.application_method || 'Online Portal',
    language_availability: Array.isArray(p.language_availability) ? p.language_availability : ['en', 'hi'],
    verification_status: p.verification_status || 'OFFICIAL_VERIFIED',
    last_checked_date: p.last_checked_date || '2026-11-26',
  }));

  if (portalType && portalType !== 'all' && portalType !== 'All') {
    return mapped.filter((p) => p.portal_type === portalType);
  }
  return mapped;
}

function getEduRank(level?: string | null): number {
  const s = String(level || '').toLowerCase();
  if (s.includes('below') || s.includes('8th')) return 0;
  if (s.includes('10th') || s.includes('matric')) return 1;
  if (s.includes('12th') || s.includes('inter')) return 2;
  if (s.includes('iti') || s.includes('vocational')) return 2;
  if (s.includes('diploma') || s.includes('polytechnic')) return 3;
  if (s.includes('master') || s.includes('post')) return 5;
  if (s.includes('degree') || s.includes('bachelor') || s.includes('graduate') || s.includes('b.tech') || s.includes('b.sc')) return 4;
  return 1;
}

export function generateLocalRecommendations(lang = 'en', payload?: any): ApiRecommendation[] {
  const eduStr = payload?.education?.qualification || payload?.profile?.current_education_level || '10th_standard';
  const studentRank = getEduRank(eduStr);

  const rawInterests: string[] = Array.isArray(payload?.interests)
    ? payload.interests.map((i: any) => (typeof i === 'string' ? i : i.code || i.name || '').toLowerCase())
    : [];

  const skillsRecord: Record<string, string> =
    payload?.skills && !Array.isArray(payload.skills)
      ? payload.skills
      : {};
  const skillList: Array<{ key: string; prof: string }> = Array.isArray(payload?.skills)
    ? payload.skills.map((s: any) => ({
        key: (typeof s === 'string' ? s : s.name || '').toLowerCase(),
        prof: s?.proficiency_level || 'intermediate',
      }))
    : Object.entries(skillsRecord).map(([k, v]) => ({ key: k.toLowerCase(), prof: String(v || 'intermediate') }));

  const rawEnv = String(
    payload?.preferences?.workEnvironment || payload?.preferences?.preferred_work_environment || 'field_practical'
  ).toLowerCase();
  const isDeskPref = ['office_desk', 'desk_remote', 'remote_desk', 'desk', 'office'].includes(rawEnv);
  const isHybridPref = ['hybrid', 'balanced', 'no_preference'].includes(rawEnv);

  const scored: Array<{ raw: any; score: number; reasons: string[] }> = [];

  for (const raw of FALLBACK_CAREERS_RAW as any[]) {
    const minRank = getEduRank(raw.minimum_education);
    if (studentRank < minRank) continue;

    const catCode = raw.category?.code || 'trades';
    const catKeywords = INTEREST_KEYWORDS_BY_CATEGORY[catCode] || [catCode];
    const titleTokens = raw.title.toLowerCase().split(/[^a-z0-9]+/).filter((w: string) => w.length > 2);
    const careerInterests = Array.from(new Set([...catKeywords, ...titleTokens]));

    let matchedInterestCount = 0;
    for (const stInt of rawInterests) {
      if (careerInterests.some((ci) => ci.includes(stInt) || stInt.includes(ci))) {
        matchedInterestCount++;
      }
    }
    const interestScore =
      rawInterests.length === 0
        ? 65
        : matchedInterestCount > 0
        ? Math.min(100, 75 + (matchedInterestCount / Math.max(1, rawInterests.length)) * 25)
        : 22;

    const careerSkills = (raw.skills || []).map((s: any) => (s.name || '').toLowerCase());
    let matchedSkillPts = 0;
    for (const sk of skillList) {
      const syns = SKILL_SYNONYMS[sk.key.replace(/\s+/g, '_')] || [];
      const directHit = careerSkills.some((cs: string) => cs.includes(sk.key.replace(/_/g, ' ')) || sk.key.includes(cs));
      const synHit = !directHit && careerSkills.some((cs: string) => syns.some((syn) => cs.includes(syn)));
      if (directHit || synHit) {
        const mult = sk.prof === 'advanced' ? 1.0 : sk.prof === 'intermediate' ? 0.85 : 0.6;
        matchedSkillPts += (directHit ? 1.0 : 0.72) * mult;
      }
    }
    const skillScore =
      skillList.length === 0
        ? 55
        : matchedSkillPts > 0
        ? Math.min(100, 58 + (matchedSkillPts / Math.max(1, careerSkills.length)) * 42)
        : 38;

    const eduScore = Math.min(100, 88 + (studentRank - minRank) * 3);
    const isCareerDesk = DESK_CATEGORIES.has(catCode);
    const prefScore = isHybridPref ? 85 : isDeskPref === isCareerDesk ? 96 : 45;

    const composite = Number((0.4 * interestScore + 0.3 * skillScore + 0.2 * eduScore + 0.1 * prefScore).toFixed(1));
    const reasons: string[] = [];
    if (matchedInterestCount > 0) {
      reasons.push(`Strong match for your interest in ${catCode.replace(/_/g, ' ')}`);
    } else {
      reasons.push(`High growth opportunity in ${catCode.replace(/_/g, ' ')}`);
    }
    reasons.push(`Eligible with your ${eduStr.replace(/_/g, ' ')} education`);
    if (matchedSkillPts > 0) {
      reasons.push('Aligns with your assessed aptitude and core skills');
    }

    scored.push({ raw, score: composite, reasons });
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, 12).map((item, idx) => ({
    id: `rec-local-${idx + 1}`,
    career_id: item.raw.id,
    match_score: item.score,
    match_reasons: item.reasons,
    status: 'active',
    career: mapRawCareer(item.raw, lang),
  }));
}
