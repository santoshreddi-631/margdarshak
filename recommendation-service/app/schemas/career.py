from typing import List, Optional, Dict, Literal, Any
from pydantic import BaseModel, Field, model_validator

class CareerSkillRequirement(BaseModel):
    name: str
    importance: Literal["required", "recommended", "optional"] = "required"
    weight: float = 1.0

class EligibilityRequirements(BaseModel):
    min_education_level: str
    allowed_streams: List[str] = Field(default_factory=lambda: ["any"])
    mandatory_rules: List[str] = Field(default_factory=list)
    preferred_qualifications: List[str] = Field(default_factory=list)

class LearningResourceItem(BaseModel):
    title: str
    provider: str
    url: str
    type: str
    is_free: bool = True

class CareerTranslationItem(BaseModel):
    title: str
    description: str
    job_responsibilities: Optional[str] = None

class CareerCatalogItem(BaseModel):
    id: str
    slug: str
    name: str
    category: str
    growth_demand: Literal["high", "steady", "emerging"] = "high"
    estimated_salary_range: str
    training_duration: str
    required_education: str
    eligibility_requirements: EligibilityRequirements
    required_skills: List[CareerSkillRequirement]
    recommended_skills: List[CareerSkillRequirement] = Field(default_factory=list)
    relevant_interests: List[str] = Field(default_factory=list)
    matching_interests: List[str] = Field(default_factory=list)
    preferred_work_environment: List[str] = Field(default_factory=list)
    ideal_career_timing: List[str] = Field(default_factory=list)
    ideal_team_dynamic: List[str] = Field(default_factory=list)
    relevant_subjects: List[str] = Field(default_factory=list)
    helpful_certifications: List[str] = Field(default_factory=list)
    learning_resources: List[LearningResourceItem] = Field(default_factory=list)
    career_pathways: Dict[str, str] = Field(default_factory=dict)
    translations: Dict[str, CareerTranslationItem] = Field(default_factory=dict)
    sample_data_verification: Optional[Dict[str, object]] = None

    @model_validator(mode="before")
    @classmethod
    def populate_interest_alias(cls, data: Any):
        if isinstance(data, dict):
            data = dict(data)
            if not data.get("relevant_interests") and data.get("matching_interests"):
                data["relevant_interests"] = data["matching_interests"]
            for list_field in ("ideal_career_timing", "ideal_team_dynamic", "relevant_subjects", "helpful_certifications"):
                val = data.get(list_field)
                if isinstance(val, str):
                    data[list_field] = [val] if val.strip() else []
                elif val is None:
                    data[list_field] = []
        return data
