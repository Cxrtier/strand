# Strand

Biotech and fashion news in one phone feed that learns what you like. No accounts, keys, tracking or costs.

- **Mix** weaves both. **Biotech** and **Fashion** focus on one. **Studio** collects stories useful for building a label.
- Each story has a short excerpt, background, a "stats lens" or "studio note", and links to the full article.
- **Taste** shows what the feed has learned, and lets you boost or hide topics.

## How it works

`scripts/fetch.py` reads public RSS feeds every 4 hours in GitHub Actions and publishes to GitHub Pages. Summaries are excerpts in the publisher's words. Background comes from `content/` and Wikipedia.

`rank.js` is a Bayesian logistic regression with a diagonal Gaussian posterior, ranked by Thompson sampling, with a 60-day half-life on old signals. It runs on your phone, and your reactions never leave it.

## Setup

1. Push this folder to a public repository with a `main` branch.
2. In **Settings > Pages**, set **Source** to **GitHub Actions**.
3. In **Actions**, run **Update stories** once.
4. Open the address it shows on your phone and add it to your home screen.

## Change it

- Sources: `content/sources.json`
- Topics and keywords: `content/topics.json`
- Background notes: `content/glossary.json` and `content/topic_background.json`

Run locally: `python3 scripts/fetch.py && python3 -m http.server 8420`
