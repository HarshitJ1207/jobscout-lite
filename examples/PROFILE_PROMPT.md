# Prompt for any LLM: resume → profile.yaml + filters.yaml

Use this if you don't use Claude Code (Claude Code users: run the `setup-profile` skill instead).
Paste everything below the line into ChatGPT, Gemini, Claude.ai or similar. Attach your resume, then fill in the four answers.
Save the two YAML blocks it returns as `me/profile.yaml` and `me/filters.yaml`, then run `./scout check` and `./scout test-filter`.

---

You are setting up a job-search tool for me. From my resume (attached) and my answers below, write two YAML files that follow the templates exactly: same keys, no extra keys.

My answers:
1. Roles I want / roles I never want:
2. Where I want to work (cities/countries, remote from where, would I move abroad, do I need a visa):
3. Years of experience and the most senior title I'd apply to:
4. Companies to exclude:

Rules for profile.yaml:
- `summary`: 100-150 words, concrete. Include role, years, main stack, one or two things I shipped with impact, what I want next and what I don't. No name, email or phone.
- `years_experience`: a number, counting full-time work only.
- `skills.strong` = what I'd be interviewed on; `skills.working` = what I've used.

Rules for filters.yaml (a cheap pre-screen; a smarter model judges fit later, so only remove obvious misses):
- `title.include`: every title word my target roles appear under, including synonyms and abbreviations. Too wide is better than too narrow.
- `title.exclude`: roles I avoid, seniority above my reach, intern, and unrelated job families that share words.
- Terms are case-insensitive whole words. Use `/regex/` only if really needed.
- `location.countries`: full English country names.
- `max_years_required`: my years + about 2.5.

Template profile.yaml:
```yaml
name: (my name, kept local)
summary: >
  ...
years_experience: 2.5
lives_in: City, Country
needs_visa_sponsorship_abroad: true
location_preference: >
  ...
target_roles: [...]
avoid_roles: [...]
skills:
  strong: [...]
  working: [...]
min_score: 40
jev:
  daily_usd_cap: 0.25
  max_jobs_per_run: 1500
```

Template filters.yaml:
```yaml
title:
  include: [...]
  exclude: [...]
location:
  countries: [...]
  cities: []
  remote: regions            # any | regions | no
  remote_regions: [...]      # e.g. APAC, Asia, Worldwide, Global, Anywhere
  unknown: keep              # keep | drop
exclude_companies: []
max_years_required: 5
description_exclude: []
```
