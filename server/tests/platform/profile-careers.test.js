// Account profiles (migration f) and Careers additions (migration g).
// - PATCH /auth/me edits profile fields only; role/email/password in the body are ignored.
// - Profile photos must really be images. Email changes need the password and a code sent to the
//   new address; other sessions end; the old address is told.
// - Vacancies: open / upcoming / closed / archived; only open ones take applications.
// - Notices: dismissal is per account and survives until the Owner re-announces.
// - Vacancy documents: owner-managed, private by default, public only when marked and listed.
import { test, after } from "node:test";
import { Api, prisma, check, prepareDatabase, makeUser, makeAdmin, enrolDirectly, signIn, ordinaryToken, cleanup, trackCleanup, PW } from "./harness.js";

const api = new Api();
after(() => cleanup(api));

// A real 1×1 PNG, and a "PNG" that is really text.
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

async function upload(path, token, field, { buf, name, type }, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
  form.append(field, new Blob([buf], { type }), name);
  const res = await fetch(api.base + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: form });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const raw = async (path, token) => {
  const res = await fetch(api.base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, type: res.headers.get("content-type"), disposition: res.headers.get("content-disposition"), body: Buffer.from(await res.arrayBuffer()) };
};
const codeFor = (address, since) => {
  const block = api.output.slice(since).split("[email: dev console, NOT sent] To: ").filter((b) => b.startsWith(address)).pop() || "";
  return /\b(\d{6})\b/.exec(block.split("\n").slice(1).join("\n"))?.[1] || null;
};

test("account profiles, vacancy states, notices and documents", async (t) => {
  await prepareDatabase();
  await api.start();
  const call = (m, p, token, body) => api.call(m, p, { token, body });

  // ── Profile ──
  const cust = await makeUser("pc-cust");
  const CT = ordinaryToken(cust);
  let r = await call("PATCH", "/auth/me", CT, { name: "Aline Uwase", phone: "0788123456", address: "Near the main gate, Huye", role: "PLATFORM_OWNER", email: "x@example.test", password_hash: "x", totp_enabled_at: new Date() });
  await check(t, r.status === 200 && r.data.user.address === "Near the main gate, Huye" && r.data.user.role === "CUSTOMER", "profile fields update; role/email/secrets in the body are ignored", r.data?.user);
  const stored = await prisma.user.findUnique({ where: { id: cust.id } });
  await check(t, stored.role === "CUSTOMER" && stored.email === cust.email && stored.password_hash === cust.password_hash && !stored.totp_enabled_at, "…nothing protected changed in the database");
  await check(t, !("password_hash" in r.data.user) && !("totp_secret_enc" in r.data.user) && !("token_version" in r.data.user), "the account response carries no secrets", Object.keys(r.data.user));
  r = await upload("/auth/me/avatar", CT, "avatar", { buf: Buffer.from("not really an image"), name: "a.png", type: "image/png" });
  await check(t, r.status === 400, "a renamed non-image is refused as a profile photo", r.status);
  r = await upload("/auth/me/avatar", CT, "avatar", { buf: PNG, name: "me.png", type: "image/png" });
  await check(t, r.status === 200 && /^\/uploads\/[\w.-]+\.png$/.test(r.data.user.avatar_url || ""), "a real PNG becomes the profile photo", r.data);
  r = await call("DELETE", "/auth/me/avatar", CT);
  await check(t, r.status === 200 && r.data.user.avatar_url === null, "the photo can be removed", r.data?.user);

  // ── Email change ──
  const newEmail = cust.email.replace("@", "+new@");
  r = await call("POST", "/auth/me/email", CT, { new_email: newEmail, current_password: "wrong-password" });
  await check(t, r.status === 400 && r.data?.code === "WRONG_PASSWORD", "changing email needs the current password", r.data);
  const other = await makeUser("pc-other");
  r = await call("POST", "/auth/me/email", CT, { new_email: other.email, current_password: PW });
  await check(t, r.status === 409, "can't take another account's email", r.status);
  const mark = api.output.length;
  r = await call("POST", "/auth/me/email", CT, { new_email: newEmail, current_password: PW });
  await check(t, r.status === 200 && r.data.pending_email === newEmail, "a code is sent to the new address", r.data);
  await check(t, (await prisma.user.findUnique({ where: { id: cust.id } })).email === cust.email, "…the old email still signs in until it's confirmed");
  const code = codeFor(newEmail, mark);
  await check(t, !!code && !codeFor(cust.email, mark), "the code goes to the new address only", { code: !!code });
  r = await call("POST", "/auth/me/email/confirm", CT, { code: code === "000000" ? "111111" : "000000" });
  await check(t, r.status === 400, "a wrong code is refused", r.status);
  r = await call("POST", "/auth/me/email/confirm", CT, { code });
  await check(t, r.status === 200 && r.data.user.email === newEmail && r.data.token, "the right code changes the email and returns a new session", r.data?.user);
  await check(t, (await call("GET", "/auth/me", CT)).status === 401, "older sessions are signed out");
  await check(t, /To: [^\n]*\n[^\n]*sign-in email was changed/i.test(api.output.slice(mark)) && api.output.slice(mark).includes(`To: ${cust.email}`), "the old address is told about the change");
  trackCleanup((db) => db.user.deleteMany({ where: { email: newEmail } }));

  // ── Vacancies ──
  const owner = await makeUser("pc-owner", { role: "PLATFORM_OWNER" });
  const O = await signIn(api, owner, await enrolDirectly(owner));
  const viewer = await makeAdmin("pc-viewer", { permissions: ["recruitment.view"] });
  const V = await signIn(api, viewer, await enrolDirectly(viewer));
  const base = { summary: "Help run the marketplace day to day.", description: "You will support businesses and customers across IsokoHub every day.", employmentType: "EMPLOYEE" };
  const make = async (title, extra = {}) => {
    const c = await call("POST", "/platform/recruitment/vacancies", O, { title, ...base, ...extra });
    trackCleanup((db) => db.vacancy.deleteMany({ where: { id: c.data.vacancy.id } }));
    return c.data.vacancy.id;
  };
  const openId = await make("Marketplace associate");
  const soonId = await make("Future role", { applicationsOpenAt: new Date(Date.now() + 7 * 864e5).toISOString() });
  for (const id of [openId, soonId]) await call("POST", `/platform/recruitment/vacancies/${id}/publish`, O, {});
  r = await call("GET", "/careers/vacancies");
  const states = Object.fromEntries((r.data?.vacancies || []).map((v) => [v.id, v.state]));
  await check(t, states[openId] === "OPEN" && states[soonId] === "UPCOMING", "public list marks open and upcoming vacancies", states);
  const applicant = await makeUser("pc-applicant", { role: "CANDIDATE" });
  r = await call("POST", `/careers/vacancies/${soonId}/apply`, ordinaryToken(applicant), { coverLetter: "I would like to apply." });
  await check(t, r.status === 409 && r.data?.code === "VACANCY_UPCOMING", "an upcoming vacancy refuses applications", r.data);

  // ── Notices ──
  r = await call("GET", "/careers/notices");
  await check(t, r.status === 200 && r.data.notices.some((n) => n.id === openId) && r.data.notices.some((n) => n.id === soonId), "newly published public vacancies appear as notices", r.data?.notices?.map((n) => n.title));
  await check(t, r.data.notices.every((n) => !("description" in n) && !("created_by_id" in n)), "notices carry only public summary fields", r.data.notices);
  const AT = ordinaryToken(applicant);
  r = await call("POST", `/careers/notices/${openId}/dismiss`, AT);
  await check(t, r.status === 200, "a signed-in visitor dismisses a notice", r.status);
  r = await call("GET", "/careers/notices", AT);
  await check(t, !r.data.notices.some((n) => n.id === openId) && r.data.notices.some((n) => n.id === soonId), "…it stays hidden for that account only", r.data?.notices?.map((n) => n.id));
  await check(t, (await call("GET", "/careers/notices")).data.notices.some((n) => n.id === openId), "…other visitors still see it");
  await check(t, (await prisma.vacancy.findUnique({ where: { id: openId } })).status === "PUBLISHED" && states[openId] === "OPEN", "dismissing doesn't change the vacancy");
  r = await call("POST", `/platform/recruitment/vacancies/${openId}/announce`, V, { reason: "Salary range added" });
  await check(t, r.status === 403, "only the owner re-announces", r.status);
  r = await call("POST", `/platform/recruitment/vacancies/${openId}/announce`, O, { reason: "Salary range added" });
  await check(t, r.status === 200, "the owner re-announces after a real update", r.status);
  r = await call("GET", "/careers/notices", AT);
  await check(t, r.data.notices.some((n) => n.id === openId), "…and the notice comes back for the account that dismissed it", r.data?.notices?.map((n) => n.id));

  // ── Vacancy documents ──
  r = await upload(`/platform/recruitment/vacancies/${openId}/attachments`, V, "file", { buf: PDF, name: "Job Description.pdf", type: "application/pdf" }, { title: "Job description" });
  await check(t, r.status === 403, "an admin can't upload vacancy documents", r.status);
  r = await upload(`/platform/recruitment/vacancies/${openId}/attachments`, O, "file", { buf: Buffer.from("MZ fake executable"), name: "guide.pdf", type: "application/pdf" }, { title: "Guide" });
  await check(t, r.status === 400, "a file whose bytes aren't a PDF is refused", r.status);
  r = await upload(`/platform/recruitment/vacancies/${openId}/attachments`, O, "file", { buf: PDF, name: "Job Description.pdf", type: "application/pdf" }, { title: "Job description", description: "Full role description" });
  await check(t, r.status === 201 && r.data.vacancy.attachments.length === 1 && r.data.vacancy.attachments[0].is_public === false, "the owner uploads a document (private until marked public)", r.data?.vacancy?.attachments);
  const aid = r.data.vacancy.attachments[0].id;
  r = await call("GET", `/careers/vacancies/${openId}`);
  await check(t, r.status === 200 && r.data.vacancy.attachments.length === 0, "a private document isn't listed publicly", r.data?.vacancy?.attachments);
  await check(t, (await raw(`/careers/vacancies/${openId}/attachments/${aid}`)).status === 404, "…or downloadable");
  r = await call("PATCH", `/platform/recruitment/vacancies/${openId}/attachments/${aid}`, O, { isPublic: true });
  await check(t, r.status === 200 && r.data.vacancy.attachments[0].is_public, "the owner publishes it", r.data?.vacancy?.attachments);
  const dl = await raw(`/careers/vacancies/${openId}/attachments/${aid}`);
  await check(t, dl.status === 200 && dl.body.subarray(0, 5).toString() === "%PDF-" && /attachment/.test(dl.disposition || ""), "visitors download the public document", { status: dl.status, disposition: dl.disposition });
  await check(t, (await raw(`/careers/vacancies/${soonId}/attachments/${aid}`)).status === 404, "a document can't be fetched through another vacancy");
  await check(t, (await raw(`/platform/recruitment/vacancies/${openId}/attachments/${aid}`, V)).status === 200, "recruitment.view admins can read vacancy documents");
  r = await call("POST", `/platform/recruitment/vacancies/${openId}/attachments/${aid}/remove`, O, { reason: "Replaced with a newer version" });
  await check(t, r.status === 200 && r.data.vacancy.attachments.length === 0, "the owner removes it", r.data?.vacancy?.attachments);
  await check(t, (await raw(`/careers/vacancies/${openId}/attachments/${aid}`)).status === 404, "a removed document is no longer downloadable");

  // ── Close, archive ──
  r = await call("POST", `/platform/recruitment/vacancies/${openId}/archive`, O, { reason: "Role filled" });
  await check(t, r.status === 409, "an open vacancy must be closed before archiving", r.status);
  await call("POST", `/platform/recruitment/vacancies/${openId}/close`, O, {});
  r = await call("GET", "/careers/vacancies");
  await check(t, r.data.vacancies.find((v) => v.id === openId)?.state === "CLOSED", "a closed vacancy stays listed as closed", r.data?.vacancies?.map((v) => [v.id, v.state]));
  r = await call("POST", `/careers/vacancies/${openId}/apply`, AT, { coverLetter: "Late application." });
  await check(t, r.status === 409 && r.data?.code === "VACANCY_CLOSED", "a closed vacancy refuses applications", r.data);
  r = await call("POST", `/platform/recruitment/vacancies/${openId}/archive`, O, { reason: "Role filled" });
  await check(t, r.status === 200, "the owner archives the closed vacancy", r.status);
  r = await call("GET", "/careers/vacancies");
  await check(t, !r.data.vacancies.some((v) => v.id === openId), "archived vacancies leave the Careers page", r.data?.vacancies?.map((v) => v.id));
  r = await call("GET", `/careers/vacancies/${openId}`);
  await check(t, r.status === 200 && r.data.vacancy.state === "ARCHIVED" && !r.data.vacancy.description, "an old link shows only that it was archived", r.data?.vacancy);
});
