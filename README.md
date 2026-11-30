# deals

Buying-group deals aggregator for mailvp.org.

- `collect.mjs` runs every 15 minutes in GitHub Actions, parses deals.resellflo.com, and publishes `deals.json` + the page to the `gh-pages` branch (single-commit, force-pushed).
- `site/index.html` is the page. `site/CNAME` sets the custom domain.
- GitHub Pages serves the `gh-pages` branch.

Manual run: Actions tab -> collect -> Run workflow.
