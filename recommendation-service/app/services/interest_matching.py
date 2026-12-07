from typing import Dict, List, Set, Tuple
from app.schemas.student import StudentInterest

DOMAIN_SYNONYMS: Dict[str, Set[str]] = {
    "technology": {
        "technology", "digital", "software", "programming", "coding", "it", "computer",
        "data", "web", "mobile", "internet", "cyber", "electronic", "electronics",
        "repair", "csc", "hardware", "networking", "automation",
    },
    "engineering": {
        "engineering", "electrical", "solar", "renewable", "energy", "mechanical",
        "trades", "practical", "technician", "machinery", "welding", "plumbing",
        "carpentry", "automobile", "ev", "drone", "maintenance", "cnc", "draftsman",
    },
    "agriculture": {
        "agriculture", "farming", "agri", "dairy", "livestock", "organic", "soil",
        "crop", "horticulture", "food", "rural", "drone", "tractor", "veterinary",
    },
    "healthcare": {
        "healthcare", "medical", "health", "nursing", "pharmacy", "clinical",
        "lab", "diagnostics", "patient", "asha", "community", "care", "emergency",
    },
    "government_services": {
        "government", "public", "civic", "administration", "panchayat", "police",
        "defence", "teaching", "psc", "upsc", "ssc", "banking", "scheme", "citizen",
    },
    "business": {
        "business", "finance", "accounting", "tally", "gst", "commerce", "retail",
        "sales", "marketing", "entrepreneurship", "enterprise", "management", "banking",
        "customer", "hospitality",
    },
    "education": {
        "education", "teaching", "training", "trainer", "skill", "coaching",
        "mentoring", "academic", "library", "anganwadi", "youth",
    },
    "design": {
        "design", "creative", "media", "graphic", "video", "editing", "content",
        "digital", "tailoring", "apparel", "fashion", "ui", "ux", "photography",
    },
    "logistics": {
        "logistics", "supply", "warehouse", "inventory", "transport", "fleet",
        "delivery", "ev", "ecommerce", "retail", "operations", "dispatch",
    },
    "electrical": {"electrical", "solar", "renewable", "energy", "wiring", "trades", "technician"},
    "programming": {"programming", "coding", "software", "web", "it", "computer", "data", "technology"},
    "practical_trades": {"trades", "practical", "hands", "technician", "mechanical", "electrical", "repair"},
}


def normalize_token(text: str) -> str:
    return text.lower().replace("_", " ").replace("-", " ").strip()


def _expand_student_tokens(student_interests: List[StudentInterest]) -> Tuple[Set[str], Set[str]]:
    direct_tokens: Set[str] = set()
    synonym_tokens: Set[str] = set()

    for si in student_interests:
        raw_parts: List[str] = []
        if si.code:
            code_clean = normalize_token(si.code)
            direct_tokens.add(code_clean)
            raw_parts.extend(code_clean.split())
            synonym_tokens.update(DOMAIN_SYNONYMS.get(si.code.lower().strip(), set()))
        if si.name:
            name_clean = normalize_token(si.name)
            direct_tokens.add(name_clean)
            for part in name_clean.split():
                if len(part) > 2:
                    raw_parts.append(part)
                    synonym_tokens.update(DOMAIN_SYNONYMS.get(part, set()))
        for p in raw_parts:
            if len(p) > 2:
                direct_tokens.add(p)
                synonym_tokens.update(DOMAIN_SYNONYMS.get(p, set()))

    synonym_tokens -= direct_tokens
    return direct_tokens, synonym_tokens


def calculate_interest_match(
    student_interests: List[StudentInterest],
    career_interests: List[str]
) -> Tuple[float, List[str]]:
    """
    Computes interest alignment score between student declared interests and career requirements
    using both exact token matches and domain-level synonym expansion.
    """
    if not career_interests:
        return 65.0, []

    if not student_interests:
        return 50.0, []

    direct_tokens, synonym_tokens = _expand_student_tokens(student_interests)
    matched_interests: List[str] = []
    match_credits = 0.0

    for ci in career_interests:
        clean_ci = normalize_token(ci)
        ci_parts = [p for p in clean_ci.split() if len(p) > 2]

        if clean_ci in direct_tokens or any(part in direct_tokens for part in ci_parts):
            matched_interests.append(ci.replace("_", " ").title())
            match_credits += 1.0
        elif clean_ci in synonym_tokens or any(part in synonym_tokens for part in ci_parts):
            matched_interests.append(ci.replace("_", " ").title())
            match_credits += 0.85

    if match_credits == 0.0:
        return 20.0, []

    ratio = min(1.0, match_credits / max(1, len(career_interests)))
    if ratio >= 0.7:
        score = 94.0 + (ratio - 0.7) * 20.0
    elif ratio >= 0.4:
        score = 78.0 + (ratio - 0.4) * 53.3
    else:
        score = 58.0 + ratio * 50.0

    score = min(100.0, max(0.0, score))
    return round(score, 2), matched_interests
