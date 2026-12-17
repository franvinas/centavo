# Releasing

Use `DEPLOYMENT.md` as the source of truth for production deploys, migrations,
smoke checks, and rollback steps.

## Quick Release Checklist

1. Run local checks:

```bash
pnpm lint
pnpm type-check
pnpm test
pnpm build
```

2. Merge to `main`.
3. Pending migrations are applied automatically by the Vercel production build
   (`scripts/vercel-build.sh`). Make sure they are backward compatible; see
   `DEPLOYMENT.md`.

4. Wait for the Vercel production deploy from `main`.
5. Run the smoke checks listed in `DEPLOYMENT.md`.

## Releasing the CLI (`centavo-cli`)

The CLI is published to npm by `.github/workflows/publish-cli.yml` when a
GitHub Release tagged `cli-v<version>` is published. It authenticates with npm
Trusted Publishing (no `NPM_TOKEN` secret) and attaches provenance.

1. In a PR, bump `version` in `packages/cli/package.json` (semver: new
   commands/flags → minor, fixes → patch) and merge it to `main`.
2. Create the release from `main`:

```bash
gh release create cli-v0.2.0 --target main --title "centavo-cli 0.2.0" --generate-notes
```

3. The workflow checks that the tag matches the package version and that the
   version is not already on npm, runs the CLI tests, builds and publishes.
   Verify with `npm view centavo-cli version`.

Tags without the `cli-v` prefix do not publish anything.

One-time setup on npmjs.com: centavo-cli → Settings → Trusted Publisher →
GitHub Actions, with owner `franvinas`, repository `centavo`, workflow
`publish-cli.yml` and environment `npm`. Then optionally set "Publishing
access" to disallow tokens.
