// Job-source adapters. fetch(companyName, slug) -> {items: [job], complete}; detail(slug, row) -> {description, location?, remote?}
import { detailSmartrecruiters, fetchAshby, fetchGreenhouse, fetchLever, fetchSmartrecruiters } from "./boards.js";
import { fetchAmazon, fetchApple, fetchAtlassian, fetchGoldman, fetchTiktok } from "./bigtech.js";
import {
  detailAvature, detailEightfold, detailJobvite, detailOracle, detailPhenom, detailWorkday, fetchAvature,
  fetchEightfold, fetchIcims, fetchJobvite, fetchOracle, fetchPhenom, fetchWorkday,
} from "./enterprise.js";

export { Blocked } from "./common.js";

export const ADAPTERS = {
  greenhouse: fetchGreenhouse, lever: fetchLever, ashby: fetchAshby, smartrecruiters: fetchSmartrecruiters,
  workday: fetchWorkday, eightfold: fetchEightfold, phenom: fetchPhenom, icims: fetchIcims, jobvite: fetchJobvite,
  oraclecloud: fetchOracle, avature: fetchAvature, amazon: fetchAmazon, apple: fetchApple, atlassian: fetchAtlassian,
  goldman: fetchGoldman, tiktok: fetchTiktok,
};

// Lazy description fetchers for sources whose listing has no (or only a teaser) description.
export const DETAILS = {
  workday: detailWorkday, eightfold: detailEightfold, smartrecruiters: detailSmartrecruiters, jobvite: detailJobvite,
  avature: detailAvature, oraclecloud: detailOracle, phenom: detailPhenom,
};

// Sources that must run one company at a time (shared rate limits / bot protection).
export const SEQUENTIAL = new Set(["workday"]);
