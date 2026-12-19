// Public job-board APIs: Greenhouse, Lever, Ashby, SmartRecruiters. Each returns the full board.
import { batch, getJson, HttpError, isoFromMs, job, stripHtml } from "./common.js";
import { inferGeo, ISO2 } from "./geo.js";

const PLACEHOLDER_LOC = new Set(["hybrid", "distributed", "in-office", "in office", "n/a", "na", "location", "remote",
  "onsite", "on-site", "multiple locations", "various", ""]);

export async function fetchGreenhouse(name, slug) {
  const d = await getJson(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`, { gap: 0.3 });
  const out = [];
  for (const j of d.jobs || []) {
    const depts = (j.departments || []).map((x) => x.name).filter(Boolean).join(", ");
    let loc = j.location?.name || "";
    const offices = (j.offices || []).map((o) => o.name).filter(Boolean);
    // Some boards put "Hybrid"/"Distributed" in location.name; the real cities are in offices.
    if (offices.length && (PLACEHOLDER_LOC.has(loc.trim().toLowerCase()) || inferGeo(loc)[0] == null)) {
      const mode = loc.trim();
      loc = offices.join(" | ") + (mode && !["n/a", "location"].includes(mode.toLowerCase()) ? ` (${mode})` : "");
    }
    out.push(job(name, "greenhouse", j.id, j.title, loc, j.absolute_url, j.updated_at, depts, stripHtml(j.content)));
  }
  return batch(out);
}

export async function fetchLever(name, slug) {
  let d;
  try {
    d = await getJson(`https://api.lever.co/v0/postings/${slug}?mode=json`, { gap: 0.3 });
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return batch([]);
    throw e;
  }
  const out = d.map((j) => {
    const c = j.categories || {};
    const loc = (c.allLocations || []).join(" | ") || c.location || "";
    return job(name, "lever", j.id, j.text, loc, j.hostedUrl, isoFromMs(j.createdAt), c.team || c.department,
      j.descriptionPlain, j.workplaceType === "remote" ? true : null);
  });
  return batch(out);
}

export async function fetchAshby(name, slug) {
  const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=false`, { gap: 0.3 });
  const out = [];
  for (const j of d.jobs || []) {
    if (j.isListed === false) continue;
    const locs = [j.location, ...(j.secondaryLocations || []).map((x) => (typeof x === "string" ? x : x.location))];
    out.push(job(name, "ashby", j.id, j.title, locs.filter(Boolean).join(" | "), j.jobUrl, j.publishedAt,
      j.team || j.department, j.descriptionPlain || stripHtml(j.descriptionHtml), j.isRemote));
  }
  return batch(out);
}

export async function fetchSmartrecruiters(name, slug) {
  const out = [];
  let offset = 0, complete = true;
  for (;;) {
    const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100&offset=${offset}`, { gap: 0.3 });
    const items = d.content || [];
    for (const j of items) {
      const l = j.location || {};
      const code = (l.country || "").toUpperCase();
      // full country name, so "Bali, ID" is Indonesia and not Idaho
      let loc = [l.city, l.region, ISO2[code] || code].filter(Boolean).join(", ");
      if (l.remote) loc = `${loc} (Remote)`.trim();
      out.push(job(name, "smartrecruiters", j.id, j.name, loc, `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
        j.releasedDate, j.department?.label, null, l.remote));
    }
    offset += 100;
    if (!items.length || offset >= (d.totalFound || 0)) break;
    if (offset >= 3000) { complete = false; break; }
  }
  return batch(out, complete);
}

export async function detailSmartrecruiters(slug, row) {
  const d = await getJson(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${row.job_id}`, { gap: 0.5 });
  const sec = d.jobAd?.sections || {};
  const desc = ["jobDescription", "qualifications", "additionalInformation", "companyDescription"]
    .filter((k) => sec[k]?.text).map((k) => stripHtml(sec[k].text)).join("\n");
  return desc ? { description: desc } : {};
}
