// Enterprise career-site systems: Workday, Eightfold, Phenom, iCIMS/Jibe, Jobvite, Oracle Recruiting Cloud, Avature.
// Slug formats are documented per adapter. All read-only: the sites' own public search endpoints.
import { batch, getJson, HttpError, isoFromS, job, postJson, request, stripHtml, uniq } from "./common.js";

// ---------------------------------------------------------------- Workday
// slug: "tenant|wdN|site" or "tenant|wdN|site|search text". Cloudflare sits in front of Workday; a challenge
// raises Blocked and the caller stops all Workday requests for the run.
const WD_GAP = 2.0;
const wdParts = (slug) => { const [tenant, wd, site, search = ""] = slug.split("|"); return { tenant, wd, site, search }; };
const wdBase = (tenant, wd) => `https://${tenant}.${wd}.myworkdayjobs.com`;

export async function fetchWorkday(name, slug) {
  const { tenant, wd, site, search } = wdParts(slug);
  const base = wdBase(tenant, wd);
  const out = [];
  let offset = 0, total = null, complete = true;
  for (;;) {
    const d = await postJson(`${base}/wday/cxs/${tenant}/${site}/jobs`,
      { limit: 20, offset, appliedFacets: {}, searchText: search }, { gap: WD_GAP, backoff: 10 });
    if (total == null || d.total) total = d.total || total || 0; // Workday reports total on the first page only
    const items = d.jobPostings || [];
    for (const j of items) {
      if (!j.externalPath) continue;
      const loc = j.locationsText || "";
      out.push(job(name, "workday", j.externalPath, j.title, loc, `${base}/en-US/${site}${j.externalPath}`,
        j.postedOn, null, null, null, /^\d+ Locations?$/.test(loc)));
    }
    offset += 20;
    if (!items.length || offset >= total) break;
    if (offset >= 2000) { complete = false; break; }
  }
  return batch(out, complete);
}

export async function detailWorkday(slug, row) {
  const { tenant, wd, site } = wdParts(slug);
  const d = await getJson(`${wdBase(tenant, wd)}/wday/cxs/${tenant}/${site}${row.job_id}`, { gap: WD_GAP, backoff: 10 });
  const info = d.jobPostingInfo || {};
  const out = { description: stripHtml(info.jobDescription) };
  const locs = [info.location, ...(info.additionalLocations || [])].filter(Boolean);
  if (locs.length) {
    let loc = locs.join(" | ");
    const country = info.country?.descriptor;
    if (country && !loc.toLowerCase().includes(country.toLowerCase())) loc += ` (${country})`;
    out.location = loc;
  }
  if (info.remoteType) out.remote = info.remoteType.toLowerCase().includes("remote") ? 1 : 0;
  return out;
}

// ---------------------------------------------------------------- Eightfold
// slug: "host|domain|query", e.g. "explore.jobs.netflix.net|netflix.com|engineer". Two API generations: v2
// answers 403 "Not authorized for PCSX" on sites that moved to PCSX, so try v2 then fall back.
const EF_GAP = 0.8;
const efParts = (slug) => { const [host, domain = "", query = ""] = slug.split("|"); return { host, domain, query }; };
const efV2 = (host, domain, query, start) => getJson(`https://${host}/api/apply/v2/jobs?domain=${domain}&start=${start}&num=10&query=${encodeURIComponent(query)}&sort_by=timestamp`, { gap: EF_GAP });
const efPcsx = async (host, domain, query, start) => (await getJson(`https://${host}/api/pcsx/search?domain=${domain}&query=${encodeURIComponent(query)}&location=&start=${start}&sort_by=timestamp`, { gap: EF_GAP })).data;

export async function fetchEightfold(name, slug) {
  const { host, domain, query } = efParts(slug);
  let kind = "v2", d;
  try {
    d = await efV2(host, domain, query, 0);
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 403 && String(e.body).includes("PCSX"))) throw e;
    kind = "pcsx";
    d = await efPcsx(host, domain, query, 0);
  }
  const out = [];
  let start = 0, complete = true;
  const total = d.count || 0;
  for (;;) {
    const pos = d.positions || [];
    for (const p of pos) {
      let locs, url, posted, remote, desc;
      if (kind === "v2") {
        locs = p.locations || [p.location];
        url = p.canonicalPositionUrl || `https://${host}/careers/job/${p.id}`;
        posted = isoFromS(p.t_create);
        remote = ["remote", "remote_local"].includes(p.work_location_option);
        desc = stripHtml(p.job_description);
      } else {
        locs = p.locations || p.standardizedLocations || [];
        url = `https://${host}${p.positionUrl || "/careers/job/" + p.id}`;
        posted = isoFromS(p.postedTs);
        remote = p.workLocationOption === "remote";
        desc = "";
      }
      out.push(job(name, "eightfold", p.id, p.name || p.posting_name, locs.filter(Boolean).join(" | "), url, posted,
        p.department, desc, remote || null));
    }
    start += pos.length;
    if (!pos.length || start >= total) break;
    if (start >= 2500) { complete = false; break; }
    d = kind === "v2" ? await efV2(host, domain, query, start) : await efPcsx(host, domain, query, start);
  }
  return batch(out, complete);
}

export async function detailEightfold(slug, row) {
  const { host, domain } = efParts(slug);
  try {
    const d = await getJson(`https://${host}/api/apply/v2/jobs/${row.job_id}?domain=${domain}`, { gap: EF_GAP });
    return { description: stripHtml(d.job_description) };
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 403)) throw e;
  }
  const d = (await getJson(`https://${host}/api/pcsx/position_details?position_id=${row.job_id}&domain=${domain}&hl=en`, { gap: EF_GAP })).data;
  return { description: stripHtml(d.jobDescription) };
}

// ---------------------------------------------------------------- Phenom
// slug: "host|refNum|country|locale|keywords", e.g. "careers.adobe.com|ADOBUS|us|en_us|software engineer"
const PH_GAP = 1.0;
const phParts = (slug) => { const [host, ref = "", country = "", locale = "", kw = ""] = slug.split("|"); return { host, ref, country, locale, kw }; };

export async function fetchPhenom(name, slug) {
  const { host, ref, country, locale, kw } = phParts(slug);
  const lang = locale.split("_")[0];
  const out = [];
  let start = 0, complete = true;
  for (;;) {
    const body = { lang: locale, deviceType: "desktop", country, pageName: "search-results", ddoKey: "refineSearch",
      sortBy: "Most recent", subsearch: "", from: start, jobs: true, counts: true,
      all_fields: ["category", "country", "city", "type"], size: 50, clearAll: false, jdsource: "facets",
      isSliderEnable: false, siteType: "external", keywords: kw, global: true, selected_fields: {}, locationData: {},
      refNum: ref };
    const d = (await postJson(`https://${host}/widgets`, body, { gap: PH_GAP })).refineSearch;
    const total = d.totalHits || 0;
    const jobs = d.data?.jobs || [];
    for (const j of jobs) {
      const locs = j.multi_location || [j.location || j.cityStateCountry];
      const id = j.jobId || j.reqId;
      out.push(job(name, "phenom", id, j.title, locs.filter(Boolean).join(" | "), `https://${host}/${country}/${lang}/job/${id}`,
        j.postedDate, j.category, j.descriptionTeaser, (j.RemoteType || "").toLowerCase() === "remote" || null));
    }
    start += jobs.length;
    if (!jobs.length || start >= total) break;
    if (start >= 2000) { complete = false; break; }
  }
  return batch(out, complete);
}

export async function detailPhenom(slug, row) {
  const t = await request("GET", row.url, { headers: { Accept: "text/html" }, gap: PH_GAP });
  const m = t.match(/phApp\.ddo\s*=\s*(\{.*?\});\s*phApp/s);
  if (!m) return {};
  const desc = stripHtml(JSON.parse(m[1]).jobDetail?.data?.job?.description);
  return desc ? { description: desc } : {};
}

// ---------------------------------------------------------------- iCIMS / Jibe
// slug: "host|keywords", e.g. "careers.amd.com|software". Descriptions are in the listing.
export async function fetchIcims(name, slug) {
  const [host, kw = ""] = slug.split("|");
  const out = [];
  let page = 1, complete = true;
  for (;;) {
    const d = await getJson(`https://${host}/api/jobs?page=${page}&limit=100&keywords=${encodeURIComponent(kw)}&sortBy=posted_date&descending=true`, { gap: 1.0 });
    const total = d.totalCount || 0;
    const items = d.jobs || [];
    for (const it of items) {
      const j = it.data || {};
      let loc = j.full_location || [j.city, j.state, j.country].filter(Boolean).join(", ");
      const extra = (j.additional_locations || []).map((a) => (typeof a === "object" ? a?.full_location : a)).filter(Boolean);
      if (extra.length) loc = [loc, ...extra].join(" | ");
      const cats = (j.categories || []).filter((c) => typeof c === "object").map((c) => c.name || "").join(", ");
      const desc = ["description", "responsibilities", "qualifications"].filter((k) => j[k]).map((k) => stripHtml(j[k])).join("\n");
      out.push(job(name, "icims", j.req_id || j.slug, j.title, loc, `https://${host}/jobs/${j.slug || j.req_id}`,
        j.posted_date, cats, desc));
    }
    if (!items.length || page * 100 >= total) break;
    if (page * 100 >= 3000) { complete = false; break; }
    page++;
  }
  return batch(out, complete);
}

// ---------------------------------------------------------------- Jobvite
// slug: company path, e.g. "nutanix". The public list page renders all jobs grouped by department (<h3>).
const JV = "https://jobs.jobvite.com";

export async function fetchJobvite(name, slug) {
  const t = await request("GET", `${JV}/${slug}/jobs`, { headers: { Accept: "text/html" }, gap: 1.0 });
  const out = [];
  const parts = t.split(/<h3[^>]*>([\s\S]*?)<\/h3>/);
  const sections = [["", parts[0]]];
  for (let i = 1; i < parts.length - 1; i += 2) sections.push([stripHtml(parts[i]), parts[i + 1]]);
  const rx = /<td class="jv-job-list-name">\s*<a href="(\/[^"]+\/job\/([^"/]+))"[^>]*>(.*?)<\/a>.*?<td class="jv-job-list-location">(.*?)<\/td>/gs;
  for (const [dept, chunk] of sections) {
    for (const m of chunk.matchAll(rx)) {
      const loc = stripHtml(m[4]).replace(/\s+/g, " ").trim();
      out.push(job(name, "jobvite", m[2], stripHtml(m[3]), loc, JV + m[1], null, dept || null, null, null,
        /^\d+ Locations?$/.test(loc)));
    }
  }
  if (!out.length && !t.includes("jv-job-list")) throw new Error("jobvite page layout changed (no jv-job-list)");
  return batch(out);
}

export async function detailJobvite(slug, row) {
  const t = await request("GET", row.url, { headers: { Accept: "text/html" }, gap: 1.0 });
  const m = t.match(/class="jv-job-detail-description"[^>]*>(.*?)<\/div>\s*(?:<div class="jv-job-detail-bottom|<\/div>)/s);
  const out = m ? { description: stripHtml(m[1]) } : {};
  const meta = t.match(/jv-job-detail-meta">(.*?)<\/p>/s);
  if (meta) {
    const parts = meta[1].split(/<span[^>]*jv-inline-separator[^>]*>/).map((x) => stripHtml(x).replace(/\s+/g, " ").trim().replace(/^[ ,]+|[ ,]+$/g, ""));
    const locs = parts.slice(1).filter((x) => x && !x.startsWith("Req."));
    if (locs.length) out.location = locs.join(" | ");
  }
  return out;
}

// ---------------------------------------------------------------- Oracle Recruiting Cloud
// slug: "host|siteNumber|keyword", e.g. "jpmc.fa.oraclecloud.com|CX_1001|software engineer"
export async function fetchOracle(name, slug) {
  const [host, site, kw = ""] = slug.split("|");
  const out = [];
  let offset = 0, complete = true;
  for (;;) {
    let finder = `findReqs;siteNumber=${site},limit=200,offset=${offset},sortBy=POSTING_DATES_DESC`;
    if (kw) finder += `,keyword=${encodeURIComponent(`"${kw}"`)}`;
    const d = await getJson(`https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${finder}`, { gap: 1.0, timeout: 60_000 });
    const it = (d.items || [{}])[0] || {};
    const total = it.TotalJobsCount || 0;
    const reqs = it.requisitionList || [];
    for (const r of reqs) {
      const loc = uniq([r.PrimaryLocation, ...(r.secondaryLocations || []).map((s) => s.Name)]).join(" | ");
      out.push(job(name, "oraclecloud", r.Id, r.Title, loc, `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${r.Id}`,
        r.PostedDate, r.JobFamily || r.JobFunction, stripHtml(r.ShortDescriptionStr),
        (r.WorkplaceType || "").toLowerCase().includes("remote") || null));
    }
    offset += reqs.length;
    if (!reqs.length || offset >= total) break;
    if (offset >= 3000) { complete = false; break; }
  }
  return batch(out, complete);
}

export async function detailOracle(slug, row) {
  const [host, site] = slug.split("|");
  const d = await getJson(`https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${row.job_id}%22,siteNumber=${site}`, { gap: 1.0, timeout: 60_000 });
  const it = (d.items || [{}])[0] || {};
  const desc = ["ExternalDescriptionStr", "ExternalResponsibilitiesStr", "ExternalQualificationsStr", "CorporateDescriptionStr"]
    .filter((k) => it[k]).map((k) => stripHtml(it[k])).join("\n");
  return desc ? { description: desc } : {};
}

// ---------------------------------------------------------------- Avature
// slug: "host|portal", e.g. "bloomberg.avature.net|careers". HTML list, ~12 per page.
export async function fetchAvature(name, slug) {
  const [host, portal = "careers"] = slug.split("|");
  const out = [];
  const seen = new Set();
  let offset = 0, complete = true, total = null;
  const rx = /<h3[^>]*>\s*<a[^>]+href="(https?:\/\/[^"]+\/JobDetail\/[^"]*?\/(\d+))"[^>]*>(.*?)<\/a>\s*<\/h3>(.*?)<\/div>\s*<\/div>/gs;
  for (;;) {
    const t = await request("GET", `https://${host}/${portal}/SearchJobs/?jobOffset=${offset}`, { headers: { Accept: "text/html" }, gap: 1.5 });
    if (total == null) { const m = t.match(/([\d,]+)\s+results/); total = m ? Number(m[1].replace(/,/g, "")) : 0; }
    let got = 0;
    for (const m of t.matchAll(rx)) {
      if (seen.has(m[2])) continue;
      seen.add(m[2]);
      got++;
      const locs = [...m[4].matchAll(/class="list-item-location"[^>]*>(.*?)<\/span>/gs)].map((x) => stripHtml(x[1]));
      out.push(job(name, "avature", m[2], stripHtml(m[3]), locs.filter(Boolean).join(" | "), m[1]));
    }
    offset += got;
    if (!got || offset >= total) break;
    if (offset >= 1500) { complete = false; break; }
  }
  if (total && out.length < total * 0.9) complete = false; // layout drift: don't let a short parse close real jobs
  return batch(out, complete);
}

export async function detailAvature(slug, row) {
  const t = await request("GET", row.url, { headers: { Accept: "text/html" }, gap: 1.5 });
  const parts = [];
  for (const m of t.matchAll(/class="article__content__view__field[^"]*field--rich-text"[^>]*>/g)) {
    const rest = t.slice(m.index + m[0].length);
    const end = rest.search(/class="article__content__view__field(?: |")|<\/article>/);
    parts.push(rest.slice(0, end >= 0 ? end : 20000));
  }
  const desc = parts.map(stripHtml).join("\n").trim();
  return desc ? { description: desc } : {};
}
