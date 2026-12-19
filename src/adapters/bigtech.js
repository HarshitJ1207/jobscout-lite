// Company-specific public career search endpoints (read-only GETs / the sites' own search POSTs).
//   amazon     slug: amazon.jobs categories joined by "+", e.g. "software-development"
//   apple      slug: team codes joined by "+"
//   atlassian  slug: "all"
//   goldman    slug: search term, e.g. "engineer"
//   tiktok     slug: job_category ids joined by "+"
// Not implemented on purpose: Google (robots.txt), Uber (403), Meta (session tokens), SAP (Cloudflare).
import { randomUUID } from "node:crypto";
import { batch, getJson, job, postJson, request, stripHtml, uniq } from "./common.js";

const joinDesc = (j, keys) => keys.filter((k) => j[k]).map((k) => stripHtml(j[k])).join("\n");

export async function fetchAmazon(name, slug) {
  const cats = slug.split("+").filter(Boolean).map((c) => `&category[]=${encodeURIComponent(c)}`).join("");
  const out = [];
  let offset = 0, complete = true;
  for (;;) {
    const d = await getJson(`https://www.amazon.jobs/en/search.json?sort=recent&offset=${offset}&result_limit=100${cats}`, { gap: 1.0 });
    const total = d.hits || 0;
    const items = d.jobs || [];
    for (const j of items) {
      let loc = j.normalized_location || j.location || "";
      try {
        const extra = (j.locations || []).map((x) => JSON.parse(x).normalizedLocation).filter((x) => x && x !== loc);
        if (extra.length) loc = [loc, ...extra].join(" | ");
      } catch { /* odd location payload: keep the main one */ }
      out.push(job(name, "amazon", j.id_icims || j.id, j.title, loc, "https://www.amazon.jobs" + (j.job_path || ""),
        j.posted_date, j.job_category, joinDesc(j, ["description", "basic_qualifications", "preferred_qualifications"])));
    }
    offset += items.length;
    if (!items.length || offset >= total) break;
    if (offset >= 5000) { complete = false; break; }
  }
  return batch(out, complete);
}

async function applePage(team, page) {
  const t = await request("GET", `https://jobs.apple.com/en-us/search?sort=newest&page=${page}&team=${team}`, { headers: { Accept: "text/html" }, gap: 1.5 });
  const m = t.match(/window\.__staticRouterHydrationData\s*=\s*JSON\.parse\("(.*?)"\);/s);
  if (!m) throw new Error("apple: hydration data not found (page layout changed)");
  return JSON.parse(JSON.parse(`"${m[1]}"`)).loaderData.search;
}

export async function fetchApple(name, slug) {
  const out = [];
  let page = 1, complete = true;
  for (;;) {
    const s = await applePage(slug, page);
    const total = s.totalRecords || 0;
    const items = s.searchResults || [];
    for (const j of items) {
      const loc = (j.locations || []).map((l) => uniq([l.city || l.name, l.stateProvince, l.countryName]).join(", ")).filter(Boolean).join(" | ");
      const id = j.id || j.positionId;
      out.push(job(name, "apple", id, j.postingTitle, loc, `https://jobs.apple.com/en-us/details/${id}/${j.transformedPostingTitle || ""}`,
        j.postDateInGMT, j.team?.teamName, j.jobSummary, j.homeOffice ? true : null));
    }
    if (!items.length || page * 20 >= total) break;
    if (page >= 100) { complete = false; break; }
    page++;
  }
  return batch(out, complete);
}

export async function fetchAtlassian(name) {
  const d = await getJson("https://www.atlassian.com/endpoint/careers/listings", { gap: 1.0, timeout: 60_000 });
  return batch(d.map((j) => job(name, "atlassian", j.id, j.title, (j.locations || []).map((x) => x.replace(/\s+/g, " ").trim()).join(" | "),
    `https://www.atlassian.com/company/careers/details/${j.id}`, j.portalJobPost?.updatedDate, j.category,
    joinDesc(j, ["overview", "responsibilities", "qualifications"]))));
}

const GS_Q = `query GetRoles($searchQueryInput: RoleSearchQueryInput!) { roleSearch(searchQueryInput: $searchQueryInput) {
 totalCount items { roleId corporateTitle jobTitle jobFunction locations { primary state country city }
 status division externalSource { sourceId } } } }`;

export async function fetchGoldman(name, slug) {
  const out = [];
  let page = 0, complete = true;
  for (;;) {
    const v = { searchQueryInput: { page: { pageSize: 50, pageNumber: page }, sort: { sortStrategy: "POSTED_DATE", sortOrder: "DESC" },
      filters: [], experiences: ["EARLY_CAREER", "PROFESSIONAL"], searchTerm: slug } };
    const d = await postJson("https://api-higher.gs.com/gateway/api/v1/graphql", { operationName: "GetRoles", query: GS_Q, variables: v },
      { gap: 1.0, headers: { Origin: "https://higher.gs.com", Referer: "https://higher.gs.com/", "x-higher-request-id": randomUUID() } });
    if (d.errors && !d.data) throw new Error(`goldman graphql: ${JSON.stringify(d.errors).slice(0, 150)}`);
    const rs = d.data.roleSearch;
    const total = rs.totalCount || 0;
    const items = rs.items || [];
    for (const j of items) {
      const locs = [...(j.locations || [])].sort((a, b) => Number(!a.primary) - Number(!b.primary));
      const loc = locs.map((l) => uniq([l.city, l.state, l.country]).join(", ")).join(" | ");
      out.push(job(name, "goldman", j.roleId, j.jobTitle, loc, `https://higher.gs.com/roles/${j.externalSource?.sourceId || j.roleId}`,
        null, j.division || j.jobFunction, `${j.corporateTitle || ""} - ${j.jobFunction || ""} - ${j.division || ""}`));
    }
    page++;
    if (!items.length || page * 50 >= total) break;
    if (page * 50 >= 2000) { complete = false; break; }
  }
  return batch(out, complete);
}

function tiktokLoc(ci) {
  const names = [];
  while (ci) { names.push(ci.en_name || ci.name); ci = ci.parent; }
  return uniq(names).join(", ");
}

export async function fetchTiktok(name, slug) {
  const cats = slug.split("+").filter(Boolean);
  const out = [];
  let offset = 0, complete = true;
  for (;;) {
    const d = await postJson("https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts",
      { recruitment_id_list: [], job_category_id_list: cats, subject_id_list: [], location_code_list: [], keyword: "", limit: 100, offset },
      { headers: { "website-path": "tiktok" }, gap: 1.0 });
    if (d.code != null && d.code !== 0) throw new Error(`tiktok api code ${d.code}: ${String(d.message).slice(0, 100)}`);
    const data = d.data || {};
    const total = data.count || 0;
    const items = data.job_post_list || [];
    for (const j of items) {
      let loc = tiktokLoc(j.city_info);
      const extra = (j.city_list || []).map(tiktokLoc);
      if (extra.length) loc = uniq([loc, ...extra]).join(" | ");
      out.push(job(name, "tiktok", j.id, j.title, loc, `https://lifeattiktok.com/search/${j.id}`, null,
        j.job_category?.en_name, [j.description, j.requirement].filter(Boolean).join("\n")));
    }
    offset += items.length;
    if (!items.length || offset >= total) break;
    if (offset >= 3000) { complete = false; break; }
  }
  return batch(out, complete);
}
