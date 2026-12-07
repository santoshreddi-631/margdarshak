from typing import Dict, List, Optional, Set, Tuple
from app.schemas.student import StudentSkill
from app.schemas.career import CareerCatalogItem

PROFICIENCY_WEIGHTS = {
    "beginner": 0.60,
    "intermediate": 0.85,
    "advanced": 1.00,
}

SKILL_SYNONYMS: Dict[str, Set[str]] = {
    "programming": {"coding", "html", "css", "javascript", "python", "software", "computer", "web", "office", "data", "it", "hardware"},
    "mathematics": {"tally", "gst", "accounting", "financial", "budgeting", "inventory", "measurement", "calculator", "data", "excel"},
    "analytical thinking": {"diagnostics", "troubleshooting", "testing", "analysis", "audit", "quality", "data", "monitoring", "routing"},
    "creativity": {"graphic", "video", "editing", "design", "pattern", "sewing", "content", "social media", "photography", "layout"},
    "communication": {"customer", "counseling", "teaching", "community", "hospitality", "english", "sales", "documentation", "public"},
    "problem solving": {"repair", "diagnostics", "troubleshooting", "installation", "maintenance", "fault", "calibration", "operation"},
    "leadership": {"supervision", "management", "coordination", "planning", "governance", "mentoring", "enterprise", "safety"},
}

def clean_text(text: str) -> str:
    return text.lower().replace("-", " ").replace("_", " ").strip()

def skill_names_match(student_skill_name: str, target_skill_name: str) -> bool:
    s = clean_text(student_skill_name)
    t = clean_text(target_skill_name)
    
    if s == t or s in t or t in s:
        return True

    # Token overlap check (e.g. "Python Programming" and "Python")
    s_tokens = set(s.split())
    t_tokens = set(t.split())
    common = s_tokens.intersection(t_tokens)
    
    # Ignore generic filler words
    common.discard("and")
    common.discard("basic")
    common.discard("fundamentals")
    common.discard("tools")
    
    return len(common) > 0


def _semantic_skill_match_factor(student_skill_name: str, target_skill_name: str) -> float:
    """Returns 1.0 for direct matches, 0.72 for semantic domain matches, or 0.0."""
    if skill_names_match(student_skill_name, target_skill_name):
        return 1.0
    s = clean_text(student_skill_name)
    t = clean_text(target_skill_name)
    t_tokens = set(t.split())
    synonyms = SKILL_SYNONYMS.get(s, set())
    if synonyms and (synonyms.intersection(t_tokens) or any(syn in t for syn in synonyms)):
        return 0.72
    return 0.0


def calculate_skill_match(
    student_skills: List[StudentSkill],
    career: CareerCatalogItem,
    relevant_subjects: Optional[List[str]] = None,
    certifications: Optional[List[str]] = None,
) -> Tuple[float, List[str], List[str]]:
    """
    Computes weighted skill match score between student declared skills, academic
    subjects/certifications, and career requirements. Required skills carry 2x weight.
    """
    required_skills = career.required_skills
    recommended_skills = career.recommended_skills

    if not required_skills and not recommended_skills:
        return 75.0, [], []

    total_max_points = 0.0
    accumulated_points = 0.0

    matching_skills: List[str] = []
    missing_skills: List[str] = []

    student_skill_map = {}
    for sk in student_skills:
        student_skill_map[clean_text(sk.name)] = sk

    def evaluate_group(items, weight_mult: float, record_missing: bool):
        nonlocal total_max_points, accumulated_points
        for item in items:
            weight = item.weight * weight_mult
            total_max_points += weight
            best_score = 0.0
            best_label = None
            for sk_clean, sk in student_skill_map.items():
                factor = _semantic_skill_match_factor(sk_clean, item.name)
                if factor > 0:
                    prof_mult = PROFICIENCY_WEIGHTS.get(sk.proficiency_level.lower(), 0.60)
                    cand = factor * prof_mult
                    if cand > best_score:
                        best_score = cand
                        best_label = f"{item.name} ({sk.proficiency_level.title()})"
            if best_score > 0 and best_label:
                accumulated_points += weight * best_score
                if best_label not in matching_skills:
                    matching_skills.append(best_label)
            elif record_missing:
                missing_skills.append(item.name)

    evaluate_group(required_skills, 2.0, True)
    evaluate_group(recommended_skills, 1.0, False)

    if total_max_points == 0.0:
        return 75.0, matching_skills, missing_skills

    raw_ratio = accumulated_points / total_max_points
    if len(student_skills) == 0:
        final_score = 40.0
    else:
        final_score = 35.0 + (raw_ratio * 65.0)

    # Subtle alignment boost from relevant school subjects & existing certifications
    bonus = 0.0
    if relevant_subjects and getattr(career, "relevant_subjects", None):
        student_subs = [clean_text(s) for s in relevant_subjects if clean_text(s)]
        career_subs = [clean_text(s) for s in career.relevant_subjects if clean_text(s)]
        matched_sub_count = sum(
            1 for cs in career_subs
            if any(skill_names_match(ss, cs) for ss in student_subs)
        )
        if matched_sub_count > 0:
            bonus += min(6.0, 3.0 * matched_sub_count)
    if certifications and getattr(career, "helpful_certifications", None):
        student_certs = [clean_text(c) for c in certifications if clean_text(c)]
        career_certs = [clean_text(c) for c in career.helpful_certifications if clean_text(c)]
        if any(ss in cs or cs in ss for ss in student_certs for cs in career_certs):
            bonus += 5.0

    final_score = min(100.0, max(0.0, final_score + bonus))
    return round(final_score, 2), matching_skills, missing_skills
