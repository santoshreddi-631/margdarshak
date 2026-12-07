from typing import List, Optional, Literal, Any, Union, Dict
from pydantic import BaseModel, Field, field_validator, model_validator

EducationLevel = Literal[
    "below_10th",
    "10th_standard",
    "12th_standard",
    "vocational_iti",
    "diploma",
    "bachelors",
    "masters"
]

ProficiencyLevel = Literal["beginner", "intermediate", "advanced"]

class StudentSkill(BaseModel):
    skill_id: Optional[str] = None
    name: str
    category: Optional[str] = None
    proficiency_level: ProficiencyLevel = "beginner"

class StudentInterest(BaseModel):
    interest_id: Optional[str] = None
    code: Optional[str] = None
    name: str

def _normalize_work_environment(val: Any) -> str:
    s = str(val or "").strip().lower()
    if s in ["field_practical", "field_outdoor", "field_work", "practical", "outdoor_field", "workshop"]:
        return "field_practical"
    if s in ["office_desk", "remote_desk", "desk", "office", "remote_home"]:
        return "office_desk"
    if s in ["hybrid", "balanced", "no_preference", "mixed"]:
        return "hybrid"
    return "field_practical"


def _normalize_learning_method(val: Any) -> str:
    s = str(val or "").strip().lower()
    if s in ["practical_hands_on", "hands_on", "practical"]:
        return "practical_hands_on"
    if s in ["classroom", "theoretical_conceptual", "theoretical", "academic"]:
        return "classroom"
    if s in ["online", "self_paced", "digital", "video"]:
        return "online"
    if s in ["apprenticeship", "apprenticeship_on_job", "on_the_job", "ojt"]:
        return "apprenticeship"
    if s in ["balanced", "mixed"]:
        return "balanced"
    return "practical_hands_on"


class StudentPreferences(BaseModel):
    preferred_work_environment: Optional[Literal["field_practical", "office_desk", "hybrid"]] = "field_practical"
    willingness_to_relocate: Optional[Literal["within_district", "within_state", "anywhere_in_india"]] = "within_state"
    preferred_learning_method: Optional[Literal["practical_hands_on", "classroom", "online", "apprenticeship", "balanced"]] = "practical_hands_on"
    career_timing: Optional[str] = None
    team_dynamic: Optional[str] = None

    @model_validator(mode="before")
    @classmethod
    def normalize_preference_aliases(cls, data: Any):
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "preferred_work_environment" in out or "workEnvironment" in out:
            out["preferred_work_environment"] = _normalize_work_environment(
                out.get("preferred_work_environment") or out.get("workEnvironment")
            )
        if "willingness_to_relocate" not in out and out.get("relocation"):
            out["willingness_to_relocate"] = out.get("relocation")
        reloc = str(out.get("willingness_to_relocate") or "").strip().lower()
        if reloc in ["local_district", "within_district"]:
            out["willingness_to_relocate"] = "within_district"
        elif reloc in ["anywhere_in_india", "anywhere", "national"]:
            out["willingness_to_relocate"] = "anywhere_in_india"
        elif reloc:
            out["willingness_to_relocate"] = "within_state"

        if "preferred_learning_method" in out or "learningStyle" in out:
            out["preferred_learning_method"] = _normalize_learning_method(
                out.get("preferred_learning_method") or out.get("learningStyle")
            )
        if not out.get("career_timing") and out.get("careerTiming"):
            out["career_timing"] = out.get("careerTiming")
        if not out.get("team_dynamic") and out.get("teamDynamic"):
            out["team_dynamic"] = out.get("teamDynamic")
        return out

class StudentProfile(BaseModel):
    id: Optional[str] = None
    full_name: Optional[str] = None
    current_education_level: str = "10th_standard"
    educational_stream: Optional[str] = None
    graduation_year: Optional[str] = None
    preferred_language: Literal["en", "te", "hi"] = "en"
    state: Optional[str] = None
    district: Optional[str] = None

    @field_validator("current_education_level", mode="before")
    @classmethod
    def normalize_education(cls, v):
        if not v:
            return "10th_standard"
        s = str(v).lower().strip().replace("-", "_").replace(" ", "_")
        if "below" in s or "8th" in s or "middle" in s:
            return "below_10th"
        if "master" in s or "post" in s or "pg" == s or "m.tech" in s or "mca" in s or "mba" in s:
            return "masters"
        if "10th" in s or "matric" in s:
            return "10th_standard"
        if "12th" in s or "inter" in s:
            return "12th_standard"
        if "iti" in s or "vocational" in s:
            return "vocational_iti"
        if "diploma" in s or "polytechnic" in s:
            return "diploma"
        if "degree" in s or "bachelor" in s or "graduate" in s or "b.tech" in s or "bsc" in s or "bca" in s:
            return "bachelors"
        return "10th_standard"

class AssessmentResponseItem(BaseModel):
    question_id: str
    selected_option_ids: List[str] = Field(default_factory=list)
    rating_value: Optional[str] = None
    text_response: Optional[str] = None

class StudentInput(BaseModel):
    user_id: Optional[str] = "guest"
    profile: Optional[StudentProfile] = None
    skills: List[StudentSkill] = Field(default_factory=list)
    interests: List[StudentInterest] = Field(default_factory=list)
    preferences: Optional[StudentPreferences] = None
    assessment_responses: List[AssessmentResponseItem] = Field(default_factory=list)
    relevant_subjects: List[str] = Field(default_factory=list)
    certifications: List[str] = Field(default_factory=list)
    language: Literal["en", "te", "hi"] = "en"
    filter_ineligible: bool = True

    @model_validator(mode="before")
    @classmethod
    def normalize_inputs(cls, data: Any):
        if not isinstance(data, dict):
            return data
        data = dict(data)
        if not data.get("relevant_subjects") and data.get("relevantSubjects"):
            data["relevant_subjects"] = data.get("relevantSubjects")
        if not data.get("certifications") and (data.get("additionalCertifications") or data.get("existingCertifications")):
            data["certifications"] = data.get("additionalCertifications") or data.get("existingCertifications")

        # Normalize interests if passed as list of strings or dicts
        raw_interests = data.get("interests", [])
        norm_interests = []
        if isinstance(raw_interests, list):
            for idx, item in enumerate(raw_interests):
                if isinstance(item, StudentInterest):
                    norm_interests.append(item)
                elif isinstance(item, str):
                    norm_interests.append({
                        "interest_id": f"i-{idx}",
                        "code": item,
                        "name": item.replace("_", " ").title(),
                    })
                elif isinstance(item, dict):
                    name = item.get("name") or item.get("code") or f"interest-{idx}"
                    norm_interests.append({
                        "interest_id": item.get("interest_id") or f"i-{idx}",
                        "code": item.get("code") or str(name).lower(),
                        "name": str(name),
                    })
                elif hasattr(item, "name"):
                    norm_interests.append(item)
            data["interests"] = norm_interests

        # Normalize skills if passed as dict of key-value or list of strings
        raw_skills = data.get("skills", [])
        norm_skills = []
        if isinstance(raw_skills, dict):
            for k, v in raw_skills.items():
                prof = v if v in ["beginner", "intermediate", "advanced"] else "intermediate"
                norm_skills.append({
                    "name": k.replace("_", " ").title(),
                    "proficiency_level": prof,
                })
            data["skills"] = norm_skills
        elif isinstance(raw_skills, list):
            for idx, s in enumerate(raw_skills):
                if isinstance(s, StudentSkill):
                    norm_skills.append(s)
                elif isinstance(s, str):
                    norm_skills.append({
                        "name": s.replace("_", " ").title(),
                        "proficiency_level": "intermediate",
                    })
                elif isinstance(s, dict):
                    name = s.get("name") or s.get("skill_name") or f"skill-{idx}"
                    prof = s.get("proficiency_level") or "intermediate"
                    if prof not in ["beginner", "intermediate", "advanced"]:
                        prof = "intermediate"
                    norm_skills.append({
                        "skill_id": s.get("skill_id"),
                        "name": str(name),
                        "category": s.get("category"),
                        "proficiency_level": prof,
                    })
                elif hasattr(s, "name"):
                    norm_skills.append(s)
            data["skills"] = norm_skills

        # Normalize preferences work environment & learning style
        prefs = data.get("preferences")
        if isinstance(prefs, dict):
            prefs = dict(prefs)
            if "preferred_work_environment" in prefs:
                prefs["preferred_work_environment"] = _normalize_work_environment(prefs["preferred_work_environment"])
            if "preferred_learning_method" in prefs:
                prefs["preferred_learning_method"] = _normalize_learning_method(prefs["preferred_learning_method"])
            data["preferences"] = prefs

        # Infer educational_stream from relevant_subjects when profile stream is unset
        prof = data.get("profile")
        subs = data.get("relevant_subjects") or []
        if isinstance(prof, dict) and not prof.get("educational_stream") and isinstance(subs, list) and subs:
            sub_set = {str(x).lower() for x in subs}
            if sub_set.intersection({"physics", "chemistry", "biology", "computer_science", "mathematics", "maths"}):
                prof = dict(prof)
                prof["educational_stream"] = "science"
                data["profile"] = prof
            elif sub_set.intersection({"accountancy", "economics", "business_studies"}):
                prof = dict(prof)
                prof["educational_stream"] = "commerce"
                data["profile"] = prof
            elif sub_set.intersection({"agriculture_subject", "vocational_iti"}):
                prof = dict(prof)
                prof["educational_stream"] = "vocational"
                data["profile"] = prof

        return data

