# Job finder

Finds design jobs every morning, ranks them by fit, and shows them on one screen.
It does not apply to anything. That is a later step.

## What it does

1. **Checks a master list of companies** (`companies.json`, 256 to start). For each one it works out where they post jobs:
   - Greenhouse, Lever, Ashby, Workable, Recruitee or SmartRecruiters: reads the company's own job feed.
   - A plain careers page: scans it for text that reads like a design job title. These are leads to confirm, and the dashboard labels them.
   - Workday, iCIMS and similar: no open feed exists, so the company is flagged "check by hand" with a link.
2. **Searches broadly** across Remotive, We Work Remotely, Himalayas, Jobicy and Remote OK (all remote), plus Adzuna for on-site and hybrid jobs around Boston if you add a free key.
3. **Keeps anything design related** and drops other trades that use the word designer (interior, instructional, game, lighting, engineering and so on).
4. **Scores each job 0 to 100** and writes `docs/data/jobs.js` for the dashboard.

Companies that turn up in the broad search but are not on your list are collected on the Companies tab so you can promote them.

## How jobs are ranked

All of this lives in `docs/lib/score.js` and every job shows its own breakdown in the dashboard.

| Signal | Points |
| --- | --- |
| Kind of design | Brand and identity 50, motion 48, packaging 48, graphic 47, type 46, color and materials 44, experiential 42, art direction 42, digital and marketing 40, illustration 38, plain "designer" 36, production 32, product and UI 28, down to design adjacent 16 |
| Where | Remote +30, Boston and close suburbs +22, location not listed +8, rest of New England +6, anywhere else -40 and hidden unless you switch Elsewhere on |
| Remote but closed to the US | Treated as Elsewhere |
| Subject you care about | +6 each, up to +18: games, music, art, packaging, Japan, cars, furniture, anime, electronics, sneakers, trading cards |
| Mentions identity, packaging, motion, experience, experimental | +3 each, up to +9 |
| Studio or agency | +8 |
| On your company list | +6 |
| Posted in the last 3, 7, 14 days | +6, +4, +2 |
| Senior title | -14 |
| Director level title | -30 |
| Junior title | -16, or -4 when the pay clears your floor or the subject is one you care about |
| Internship | -35 |
| Pay listed under your floor | -25, or -6 when the subject is one you care about |
| Pay listed at or above your floor | +8 |

The raw total is divided by 1.25 and capped at 100.

**Your pay floor is typed into the dashboard and stays in that browser.** It is never written to the repo.

## Set it up on GitHub

1. Create a new repo on GitHub (for example `job-finder`) and push these files to it.
2. In the repo: **Settings, Actions, General, Workflow permissions**, choose **Read and write permissions**.
3. **Actions, collect jobs, Run workflow.** The first run takes longest because it looks up all 256 careers pages. After that it runs by itself every morning around 5:17 Eastern.
4. To view the dashboard, pick one:
   - **GitHub Pages:** Settings, Pages, deploy from branch `main`, folder `/docs`. On a free GitHub account this needs the repo to be public.
   - **Private:** keep the repo private, pull it, and open `docs/index.html` in a browser. It works straight from the file, no server needed.
5. Optional, for local Boston listings: make a free key at developer.adzuna.com, then add repo secrets `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`.

### Before you make it public

A public repo and Pages site named `job-finder` under your GitHub username can be found by anyone who looks at your profile. Nothing in these files names you, and your pay floor and your applied, starred and hidden marks never leave your browser, but the page itself shows what you are looking for. If that matters, keep the repo private and open the file locally, or host `docs/` somewhere only you can reach.

`config.json` already excludes your current employer from every result (`excludeCompanies`).

## Using the dashboard

- Filters on the left, ranked list in the middle, the selected job on the right.
- Keys: `j` `k` move, `o` open the posting, `a` mark applied, `s` star, `x` hide, `/` search.
- Marks are stored in the browser. Use "Save my marks to a file" to move them to another browser.
- **Companies** shows how each company on your list is being checked and which ones need a look by hand.
- **Sources** shows what worked and what failed on the last run.
- **Other boards** is a set of saved searches for sites that do not allow automated reading (LinkedIn, Indeed, design boards, staffing firms).

## Changing things

- **Add or drop a company:** edit `companies.json`. `name` and `url` are required. `loc` is used when a careers page does not say where a job is. `tags` can be any of the subjects in the table above. If you know the job system you can skip the lookup: `"ats": {"type": "greenhouse", "token": "theirboardname"}`. If you know the careers page: `"careers": "https://..."`.
- **Change what counts as a design job or how it scores:** `docs/lib/score.js`.
- **Change search terms, the Boston radius, or the saved board links:** `config.json`.
- **Run it yourself:** `npm run collect` (Node 20 or newer, no packages to install). `npm test` runs the whole pipeline against saved sample responses.

## What it cannot do, and what has not been checked

- **It has not run against the live web yet.** It was built and tested offline against sample responses. The Greenhouse, Ashby, Lever, Himalayas, Jobicy, Remotive and We Work Remotely formats were checked against their documentation on Dec 14, 2026. Workable, Recruitee, SmartRecruiters, Remote OK and the Adzuna `distance` and `max_days_old` options were written from memory of their public formats. If one is wrong it shows as Failed on the Sources tab and nothing else breaks.
- **The company list is a first seed** of studios, agencies and in-house teams. The web addresses were not verified one by one. The first run shows which could not be reached, on the Companies tab.
- **LinkedIn and Indeed are not read.** Both forbid automated collection. Adzuna covers part of that ground, and the saved searches cover the rest by hand.
- **Careers page scans miss things.** Pages that load jobs with scripts, or list them as images or PDFs, come back empty.
- **Pay is only as good as the posting.** Most postings do not list it, and those jobs are left alone by the pay rule.

## Credit

Remote listings come from Remotive, We Work Remotely, Himalayas, Jobicy and Remote OK. Their terms ask for credit and a link back to the original posting, which the dashboard does on every job. Local listings come from Adzuna. Typeface: Tomorrow (SIL Open Font License, see `docs/fonts/OFL.txt`).
