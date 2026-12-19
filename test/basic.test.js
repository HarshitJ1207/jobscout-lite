// Offline tests: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { inferGeo } from "../src/adapters/geo.js";
import { stripHtml } from "../src/adapters/common.js";
import { loadFilters } from "../src/config.js";
import { check, yearsRequired } from "../src/filters.js";
import { compute } from "../src/score.js";
import { trimDescription } from "../src/trim.js";

test("geo", () => {
  assert.deepEqual(inferGeo("Bengaluru, Karnataka, IN | London, GB"), ["India", ["India", "United Kingdom"], "India"]);
  assert.deepEqual(inferGeo("Remote, EMEA"), [null, [], "Europe"]);
  assert.deepEqual(inferGeo("Laurel, MD"), ["United States", ["United States"], "North America"]);
  assert.deepEqual(inferGeo("Jakarta, Jakarta Raya, IDN")[0], "Indonesia");
  assert.deepEqual(inferGeo("US-CA-Menlo Park")[0], "United States");
});

test("years required", () => {
  assert.equal(yearsRequired("Minimum of 5 years of experience with a BS, or 3 years with an MS."), 3);
  assert.equal(yearsRequired("5+ years experience preferred. 2+ years of experience in Java."), 2);
  assert.equal(yearsRequired("3-5 years of experience. Founded 20 years ago."), 3);
  assert.equal(yearsRequired("No numbers here."), null);
});

test("filter rules (examples/filters.yaml)", () => {
  const f = loadFilters(new URL("../examples/filters.yaml", import.meta.url).pathname);
  const J = (title, location, countries = "", remote = 0, description = "") =>
    ({ company: "X", title, location, country: null, countries, remote, description });
  assert.equal(check(J("Backend Engineer", "Bengaluru, India", "India"), f)[0], true);
  assert.equal(check(J("Back-End Developer", "Pune", "India"), f)[0], true);
  assert.equal(check(J("Member of Technical Staff", "Bangalore", "India"), f)[0], true);
  assert.equal(check(J("Staff Software Engineer", "Bangalore", "India"), f)[0], false);
  assert.equal(check(J("Senior Backend Engineer", "Bangalore", "India"), f)[0], false);
  assert.equal(check(J("Software Engineer", "Remote", "", 1), f)[0], true);
  assert.equal(check(J("Software Engineer", "Remote - US", "United States", 1), f)[0], false);
  assert.equal(check(J("Software Engineer", "London", "United Kingdom"), f)[0], false);
  assert.equal(check(J("SDE-2", "Hyderabad", "India", 0, "You have 7+ years of experience."), f)[0], false);
});

test("html + trim", () => {
  assert.equal(stripHtml("<p>A &amp; B</p><p>C&#39;s</p>"), "A & B\n C's"); // same as the Python version
  const t = trimDescription("<h3>Responsibilities</h3><p>Build APIs in Go.</p><h3>Benefits</h3><p>Free food. Visa sponsorship available.</p>");
  assert.match(t, /Build APIs in Go/);
  assert.doesNotMatch(t, /Free food/);
  assert.match(t, /Key lines: Visa sponsorship available/);
});

test("score formula", () => {
  const best = { overall_fit: { score: 4 }, stack_match: { score: 4 }, level_fit: { choice: "right_level" },
    location_fit: { choice: "fits" }, red_flags: { noul: 0 } };
  assert.equal(compute(best), 100);
  assert.ok(compute({ ...best, location_fit: { choice: "does_not_fit" } }) <= 30);
  assert.ok(compute({ ...best, level_fit: { choice: "too_senior" } }) < compute({ ...best, level_fit: { choice: "stretch" } }));
});
