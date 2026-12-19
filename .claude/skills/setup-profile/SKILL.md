---
name: setup-profile
description: Turn the user's resume into me/profile.yaml and me/filters.yaml for jobscout-lite, then validate and tune the filter. Use when the user says "set me up", "here's my resume", "create my profile", "make my filters", or when me/profile.yaml or me/filters.yaml is missing.
---

# Set up profile + filters from a resume

Goal: two files the user owns, `me/profile.yaml` (what Jev reads to judge fit) and `me/filters.yaml` (free rules that pick which jobs reach Jev). The formats are in `examples/profile.yaml` and `examples/filters.yaml`. Read both before writing anything.

## 1. Get the resume and the preferences

- Ask for the resume path if not given (PDF, DOCX, TXT or MD). Read it. A copy can live at `me/resume.pdf` (gitignored).
- The resume doesn't say what the user *wants*, so ask in one message (skip anything already said):
  1. Which roles do you want? Which do you never want?
  2. Where: which cities or countries, remote from where, and would you move abroad (do you need a visa)?
  3. Seniority: what's the most senior title you'd apply to? How many years of experience do you have?
  4. Any companies to exclude (for example your current employer)?

## 2. Write me/profile.yaml

Follow `examples/profile.yaml` key for key. Unknown keys are rejected.
- `summary`: 100-150 words, concrete. Include role, years, main stack, one or two things they shipped with impact, what they want next and what they don't. Third person or no pronouns. No name, email or phone: Jev receives this text.
- `years_experience`: a number, counting full-time work only (internships count about half).
- `target_roles` / `avoid_roles`: short role names.
- `skills.strong`: what they'd be interviewed on. `skills.working`: what they've used.
- `lives_in`, `location_preference`, `needs_visa_sponsorship_abroad`: from step 1.
- Keep `min_score: 40` and the `jev:` block from the example unless the user says otherwise.

## 3. Write me/filters.yaml

This is a cheap pre-screen. Jev judges fit later, so the filter only has to remove obvious misses. Aim for a few hundred passing jobs out of ~25,000.
- `title.include`: every title word the user's target roles show up under, including synonyms and abbreviations. For a backend SWE: backend, software engineer, sde, swe, platform engineer, member of technical staff, and so on. Too narrow is worse than too wide.
- `title.exclude`: avoided roles, plus seniority above their reach (staff, principal, director, manager, lead or architect if they're junior), intern, and unrelated families that share words (sales engineer, support engineer, QA).
- Terms match whole words, case-insensitive. A space also matches - _ /. Use `/regex/` only when needed.
- `location.countries`: full English country names (India, United Kingdom, Germany). Add `cities` only for places the country detection might miss.
- `location.remote`: `regions` is a good default, with `remote_regions` covering the user's region (for India: APAC, Asia, Worldwide, Global, Anywhere).
- `max_years_required`: their years + about 2.5, or null.
- If they want abroad with sponsorship, add those countries. Jev's `location_fit` will then judge visa support per job.

## 4. Validate and tune (free)

```bash
./scout check                 # fix every FAIL
./scout run --dry-run         # first time: fetches all companies (~3-5 min), filters, shows Jev cost. Spends nothing.
./scout test-filter --sample 25
```
- Read the random passes. Is each one worth a Jev call? If not, add `exclude` terms.
- Read the rejects that matched an include term. Are any wanted? If so, loosen the rule that rejected them.
- Read the top reject reasons for surprises (for example a whole country rejected).
- After edits: `./scout run --dry-run --skip-fetch` (instant) to see the new pass count and cost.
- Stop when passes look right and the estimated cost is fine for the user (usually under $0.10).

## 5. Hand off

Tell the user the pass count and estimated Jev cost, then ask before the first real run (it spends their Jev money): `./scout run`. Then `./scout jobs` to review, or `./scout serve` for the web page.

Warn once: editing the profile later re-scores everything already scored on the next run (a few cents).
