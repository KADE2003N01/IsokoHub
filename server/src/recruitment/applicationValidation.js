import { AppError } from "../utils/errors.js";
import { cleanText } from "../platform/actors.js";

export const EMPLOYMENT_STATUSES = ["EMPLOYED", "SELF_EMPLOYED", "UNEMPLOYED", "STUDENT", "OTHER"];
export const OPTIONAL_DOCUMENT_CATEGORIES = ["REFERENCE", "ACADEMIC_CERTIFICATE", "PROFESSIONAL_CERTIFICATE", "PORTFOLIO", "OTHER"];

/** The applicant's photo or scan of the ID/passport whose number they entered. Field name "id_document". */
export const ID_DOCUMENT_CATEGORY = "ID_DOCUMENT";
/** How the applicant prefers to be contacted first (at least one). */
export const CONTACT_CHANNELS = ["PHONE", "EMAIL"];

export const STATEMENT_WORDS = { min: 300, max: 500 };
export const countWords = (text) => (String(text || "").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;

// ── Anti-padding ──
// Links are allowed but don't count as words (a pasted URL would otherwise count as 5–10
// "words": http, localhost, careers, …). Links glued together without spaces are split apart.
const LINK_START = /(?:https?:\/\/|www\.)/gi;
const LINKS = /(?:https?:\/\/|www\.)[^\s]*?(?=(?:https?:\/\/|www\.)|\s|$)/gi;
const STOP_WORDS = new Set("a about after all also am an and any are as at be because been before being but by can could did do does each for from had has have he her his how i if in into is it its just me more most my no not of on once only or other our out over own same she so some such than that the their them then there these they this those through to too under up very was we were what when where which while who why will with would you your".split(" "));
const MAX_LINKS = 10;
const MAX_SAME_LINK = 2;
const MAX_SAME_SENTENCE = 2;
const MIN_DISTINCT_RATIO = 0.3; // share of distinct words; ordinary prose of 300+ words is about 0.45–0.65
const MAX_ONE_WORD_SHARE = 0.12; // a single non-trivial word; role terms ("customer") sit well below 0.06

const withoutLinks = (text) => String(text || "").replace(LINKS, " ");
/** Words that count toward the statement length: links excluded. */
export const countStatementWords = (text) => countWords(withoutLinks(text));

/** Why a statement looks padded, or null. Only obvious padding is refused. */
export function statementPaddingProblem(text) {
  const links = (String(text).match(LINKS) || []).map((l) => l.toLowerCase().replace(/[).,;:!?'"’]+$/, ""));
  const linkStarts = (String(text).match(LINK_START) || []).length;
  if (linkStarts > MAX_LINKS) return `Use at most ${MAX_LINKS} links in your statement. Put portfolio and profile links in the links field instead.`;
  const perLink = new Map();
  for (const l of links) perLink.set(l, (perLink.get(l) || 0) + 1);
  if ([...perLink.values()].some((n) => n > MAX_SAME_LINK)) return "Your statement repeats the same link several times. Mention each link once and write the rest in your own words.";

  const plain = withoutLinks(text);
  const perSentence = new Map();
  for (const s of plain.split(/[.!?\n]+/)) {
    const norm = (s.toLowerCase().match(/\p{L}+/gu) || []).join(" ");
    if (norm.split(" ").length < 4) continue;
    perSentence.set(norm, (perSentence.get(norm) || 0) + 1);
  }
  if ([...perSentence.values()].some((n) => n > MAX_SAME_SENTENCE)) return "Your statement repeats the same sentence several times. Each sentence should add something new.";

  const words = (plain.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []);
  if (words.length >= 100) {
    if (new Set(words).size / words.length < MIN_DISTINCT_RATIO) return "Your statement repeats the same few words. Write it in full sentences in your own words.";
    const perWord = new Map();
    for (const w of words) if (w.length > 2 && !STOP_WORDS.has(w)) perWord.set(w, (perWord.get(w) || 0) + 1);
    const top = Math.max(0, ...perWord.values());
    if (top / words.length > MAX_ONE_WORD_SHARE) return "Your statement repeats one word far too often. Write it in full sentences in your own words.";
  }
  return null;
}

/** The application statement: 300–500 words, links not counted, no obvious padding (up to 8,000 characters). */
export function validateApplicationStatement(value) {
  const text = cleanText(value, { field: "Application statement", min: 30, max: 8000 });
  const words = countStatementWords(text);
  if (words < STATEMENT_WORDS.min || words > STATEMENT_WORDS.max) {
    throw new AppError(`The application statement must be ${STATEMENT_WORDS.min} to ${STATEMENT_WORDS.max} words (yours has ${words}; links don't count).`, 400, "VALIDATION");
  }
  const padding = statementPaddingProblem(text);
  if (padding) throw new AppError(padding, 400, "VALIDATION");
  return text;
}

// Statuses that make some education and experience fields mandatory.
export const NEEDS_INSTITUTION = ["EMPLOYED", "SELF_EMPLOYED", "STUDENT"];
export const NEEDS_GRADUATION_YEAR = ["STUDENT", "EMPLOYED"];
export const NEEDS_EXPERIENCE_YEARS = ["STUDENT", "EMPLOYED", "SELF_EMPLOYED"];

/** National ID or passport number: 5–30 letters/digits, spaces or hyphens allowed. */
function cleanIdNumber(raw) {
  const value = cleanText(raw, { field: "ID number", min: 5, max: 30 }).replace(/\s+/g, " ").toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 -]*$/.test(value) || value.replace(/[^A-Z0-9]/g, "").length < 5) {
    throw new AppError("Enter your national ID or passport number (letters and digits only).", 400, "VALIDATION");
  }
  return value;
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

  const idNumber = cleanIdNumber(data.idNumber);
  const phone = cleanApplicantPhone(data.phone, "Phone number");
  const alternativePhone = cleanApplicantPhone(data.alternativePhone, "Alternative phone number", true);
  const country = cleanLocation(data.country, "Country", 80);
  const city = cleanLocation(data.city, "City or location", 120);
  const employmentStatus = EMPLOYMENT_STATUSES.includes(data.employmentStatus) ? data.employmentStatus : null;
  if (!employmentStatus) throw new AppError("Choose your current employment status.", 400, "VALIDATION");
  const educationLevel = cleanText(data.educationLevel, { field: "Highest education", min: 2, max: 80 });
  const institution = cleanText(data.institution, { field: "Institution", min: 2, max: 160, optional: !NEEDS_INSTITUTION.includes(employmentStatus) }) || null;
  const fieldOfStudy = cleanText(data.fieldOfStudy, { field: "Field of study", min: 2, max: 120 });
  const graduationYear = data.graduationYear !== undefined && data.graduationYear !== null && data.graduationYear !== "" ? Number(data.graduationYear) : null;
  if (graduationYear === null && NEEDS_GRADUATION_YEAR.includes(employmentStatus)) {
    throw new AppError("Enter your graduation year (or expected year if you are still studying).", 400, "VALIDATION");
  }
  if (graduationYear !== null && (!Number.isInteger(graduationYear) || graduationYear < 1950 || graduationYear > new Date().getFullYear() + 10)) {
    throw new AppError("Enter a valid graduation year.", 400, "VALIDATION");
  }

  const yearsGiven = data.experienceYears !== undefined && data.experienceYears !== null && data.experienceYears !== "";
  if (!yearsGiven && NEEDS_EXPERIENCE_YEARS.includes(employmentStatus)) {
    throw new AppError("Enter your years of relevant experience (0 if none yet).", 400, "VALIDATION");
  }
  const experienceYears = yearsGiven ? Number(data.experienceYears) : 0;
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

  const channels = Array.isArray(data.contactChannels) ? [...new Set(data.contactChannels.map(String))] : [];
  if (!channels.length) throw new AppError("Choose how we should contact you first: phone, email or both.", 400, "VALIDATION");
  if (channels.some((c) => !CONTACT_CHANNELS.includes(c))) throw new AppError("Choose phone and/or email as your contact channel.", 400, "VALIDATION");
  const contactChannels = CONTACT_CHANNELS.filter((c) => channels.includes(c));

  if (data.declaration !== true) throw new AppError("Confirm that your application details are accurate.", 400, "VALIDATION");
  return {
    legalName,
    idNumber,
    accountIdentity: {
      userId: account.id,
      displayName: account.name,
      email: account.email,
      role: account.role,
    },
    phone,
    alternativePhone,
    contactChannels,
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
  let idDocument = null;
  let optionalCount = 0;
  const requiredIds = new Set(requirements.map((requirement) => Number(requirement.id)));

  for (const file of files) {
    if (file.fieldname === "cv") {
      if (cv) throw new AppError("Upload only one CV.", 400, "VALIDATION");
      cv = file;
      mapped.push({ file, kind: "CV", requirementId: null, requirementLabel: null, category: null });
      continue;
    }
    if (file.fieldname === "id_document") {
      if (idDocument) throw new AppError("Upload only one ID or passport file.", 400, "VALIDATION");
      idDocument = file;
      mapped.push({ file, kind: "SUPPORTING", requirementId: null, requirementLabel: "ID or passport", category: ID_DOCUMENT_CATEGORY });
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
  if (!idDocument) throw new AppError("Upload a photo or scan of your national ID or passport (PDF, JPG or PNG).", 400, "VALIDATION");
  if (optionalCount > 5) throw new AppError("Upload no more than five optional supporting documents.", 400, "VALIDATION");
  if (optionalCount + requirements.length === 0) {
    throw new AppError("Add at least one supporting document (for example a certificate or a reference).", 400, "VALIDATION");
  }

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
