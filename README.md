# deals

Buying-group deals aggregator for mailvp.org.

- `collect.mjs` runs in GitHub Actions at :07, :22, :37 and :52 every hour (UTC cron), parses deals.resellflo.com, keeps change history (events, first seen, capacity fill rate, vanished deals), and deploys `deals.json` + the page straight to GitHub Pages (source: GitHub Actions).
- `site/index.html` is the page. The custom domain is set in the repo's Pages settings.
- `.github/workflows/health.yml` runs daily and fails (GitHub emails the owner) if `deals.json` is stale, short, or carries collector errors.
- The collect workflow commits a keepalive file every 30 days so GitHub never disables the schedule.

Manual run: Actions tab -> collect -> Run workflow.
