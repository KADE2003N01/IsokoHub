import { AppError } from "../utils/errors.js";
import { cleanText } from "../platform/actors.js";

export const EMPLOYMENT_STATUSES = ["EMPLOYED", "SELF_EMPLOYED", "UNEMPLOYED", "STUDENT", "OTHER"];
export const OPTIONAL_DOCUMENT_CATEGORIES = ["REFERENCE", "ACADEMIC_CERTIFICATE", "PROFESSIONAL_CERTIFICATE", "PORTFOLIO", "OTHER"];

export function validateApplicationStatement(value) {
  return cleanText(value, { field: "Application statement", min: 30, max: 6000 });
}

function cleanApplicantPhone(raw, field, optional = false) {
  const phone = cleanText(raw, { field, min: 7, max: 30, optional });
  if (!phone) return null;
  if (!/^\+?[\d\s().-]+$/.test(phone)) throw new AppError(`${field} must be a valid phone number.`, 400, "VALIDATION");
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) throw new AppError(`${field} must contain 7 to 15 digits.`, 400, "VALIDATION");
  return phone.replace(/\s+/g, " ");
}

function cleanLocation(raw, field, max) {
  const value = cleanText(raw, { field, min: 2, max }).replace(/\s+/g, " ");
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .,'’()-]*$/u.test(value)) {
    throw new AppError(`${field} contains invalid characters.`, 400, "VALIDATION");
  }
  return value;
}

function cleanLinks(raw) {
  if (raw === undefined || raw === null || raw === "") return [];
  if (!Array.isArray(raw)) throw new AppError("Portfolio links must be a list.", 400, "VALIDATION");
  if (raw.length > 5) throw new AppError("Add no more than five profile or portfolio links.", 400, "VALIDATION");
  const links = raw.map((entry) => {
    const text = cleanText(entry, { field: "Profile or portfolio link", max: 2048 });
    let url;
    try {
      url = new URL(text);
    } catch {
      throw new AppError("Enter a valid profile or portfolio link.", 400, "VALIDATION");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new AppError("Profile or portfolio links must use HTTP or HTTPS and contain no credentials.", 400, "VALIDATION");
    }
    return url.toString();
  });
  if (new Set(links).size !== links.length) throw new AppError("Remove duplicate profile or portfolio links.", 400, "VALIDATION");
  return links;
}

export function applicationSnapshot(input, account, vacancy) {
  let data = input;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      throw new AppError("Application details must be valid JSON.", 400, "VALIDATION");
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new AppError("Complete the required application details.", 400, "VALIDATION");
  }

  const legalName = cleanText(data.legalName, { field: "Legal name", min: 2, max: 120 }).replace(/\s+/g, " ");
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(legalName)) {
    throw new AppError("Enter a legal name using letters, spaces, apostrophes, periods or hyphens.", 400, "VALIDATION");
  }

  const phone = cleanApplicantPhone(data.phone, "Phone number");
  const alternativePhone = cleanApplicantPhone(data.alternativePhone, "Alternative phone number", true);
  const country = cleanLocation(data.country, "Country", 80);
  const city = cleanLocation(data.city, "City or location", 120);
  const educationLevel = cleanText(data.educationLevel, { field: "Highest education", min: 2, max: 80 });
  const institution = cleanText(data.institution, { field: "Institution", min: 2, max: 160 });
  const fieldOfStudy = cleanText(data.fieldOfStudy, { field: "Field of study", min: 2, max: 120 });
  const graduationYear = data.graduationYear ? Number(data.graduationYear) : null;
  if (graduationYear !== null && (!Number.isInteger(graduationYear) || graduationYear < 1950 || graduationYear > new Date().getFullYear() + 10)) {
    throw new AppError("Enter a valid graduation year.", 400, "VALIDATION");
  }

  const experienceYears = Number(data.experienceYears);
  if (!Number.isFinite(experienceYears) || experienceYears < 0 || experienceYears > 60) {
    throw new AppError("Enter years of relevant experience from 0 to 60.", 400, "VALIDATION");
  }
  const experienceSummary = cleanText(data.experienceSummary, { field: "Experience summary", min: 2, max: 3000 });
  const list = (value, field) => {
    const items = Array.isArray(value) ? value : [];
    const cleaned = items.map((item) => String(item).trim()).filter(Boolean);
    if (!cleaned.length) throw new AppError(`Add at least one ${field.toLowerCase()}.`, 400, "VALIDATION");
    if (cleaned.length > 20 || cleaned.some((item) => item.length > 80)) {
      throw new AppError(`${field} must contain no more than 20 entries of 80 characters or fewer.`, 400, "VALIDATION");
    }
    return [...new Set(cleaned)];
  };

  const employmentStatus = EMPLOYMENT_STATUSES.includes(data.employmentStatus) ? data.employmentStatus : null;
  if (!employmentStatus) throw new AppError("Choose your current employment status.", 400, "VALIDATION");
  const employmentStatusOther = employmentStatus === "OTHER"
    ? cleanText(data.employmentStatusOther, { field: "Employment status explanation", min: 2, max: 300 })
    : null;
  if (employmentStatus !== "OTHER" && typeof data.employmentStatusOther === "string" && data.employmentStatusOther.trim()) {
    throw new AppError("Only provide an employment status explanation when you choose Other.", 400, "VALIDATION");
  }

  const availableImmediately = data.availableImmediately === true;
  let availableFrom = null;
  if (availableImmediately) {
    if (!vacancy.allow_immediate_availability) {
      throw new AppError("This vacancy does not accept immediate availability.", 400, "VALIDATION");
    }
  } else {
    const date = typeof data.availableFrom === "string" ? data.availableFrom.trim() : "";
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new AppError("Enter a valid availability date.", 400, "VALIDATION");
    }
    if (date < new Date().toISOString().slice(0, 10)) {
      throw new AppError("Availability cannot be in the past. Choose immediate availability if this vacancy allows it.", 400, "VALIDATION");
    }
    availableFrom = date;
  }

  if (data.declaration !== true) throw new AppError("Confirm that your application details are accurate.", 400, "VALIDATION");
  return {
    legalName,
    accountIdentity: {
      userId: account.id,
      displayName: account.name,
      email: account.email,
      role: account.role,
    },
    phone,
    alternativePhone,
    country,
    city,
    employmentStatus,
    employmentStatusOther,
    education: { level: educationLevel, institution, fieldOfStudy, graduationYear },
    experience: { years: experienceYears, summary: experienceSummary },
    skills: list(data.skills, "Skills"),
    softSkills: list(data.softSkills, "Personal strengths"),
    profileLinks: cleanLinks(data.profileLinks),
    availableFrom,
    availableImmediately,
    declaration: true,
  };
}

export function mapApplicationUploads(files, requirements) {
  const byRequirement = new Map();
  const mapped = [];
  let cv = null;
  let optionalCount = 0;
  const requiredIds = new Set(requirements.map((requirement) => Number(requirement.id)));

  for (const file of files) {
    if (file.fieldname === "cv") {
      if (cv) throw new AppError("Upload only one CV.", 400, "VALIDATION");
      cv = file;
      mapped.push({ file, kind: "CV", requirementId: null, requirementLabel: null, category: null });
      continue;
    }
    const requirementMatch = /^requirement_(\d+)$/.exec(file.fieldname);
    if (requirementMatch) {
      const requirementId = Number(requirementMatch[1]);
      if (!requiredIds.has(requirementId)) throw new AppError("A supporting document does not match this vacancy's requirements.", 400, "VALIDATION");
      const matches = byRequirement.get(requirementId) || [];
      matches.push(file);
      byRequirement.set(requirementId, matches);
      continue;
    }
    const optionalMatch = /^optional_([A-Z_]+)$/.exec(file.fieldname);
    if (optionalMatch && OPTIONAL_DOCUMENT_CATEGORIES.includes(optionalMatch[1])) {
      optionalCount += 1;
      mapped.push({ file, kind: "SUPPORTING", requirementId: null, requirementLabel: null, category: optionalMatch[1] });
      continue;
    }
    throw new AppError("An uploaded document has an unsupported field or category.", 400, "VALIDATION");
  }

  if (!cv) throw new AppError("Upload your CV as a PDF, JPG or PNG (up to 5 MB).", 400, "VALIDATION");
  if (optionalCount > 5) throw new AppError("Upload no more than five optional supporting documents.", 400, "VALIDATION");

  for (const requirement of requirements) {
    const matches = byRequirement.get(requirement.id) || [];
    if (matches.length !== 1) {
      throw new AppError(
        matches.length ? `Upload exactly one file for “${requirement.label}”.` : `Upload the required document: ${requirement.label}.`,
        400,
        "VALIDATION",
      );
    }
    mapped.push({
      file: matches[0],
      kind: "SUPPORTING",
      requirementId: requirement.id,
      requirementLabel: requirement.label,
      category: null,
    });
  }
  return mapped;
}
