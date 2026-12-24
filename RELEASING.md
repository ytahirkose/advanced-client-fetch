# Releasing

`.github/workflows/release.yml` publishes `advanced-client-fetch` and then `advanced-client-fetch-axios-adapter` with **npm trusted publishing** (OIDC): no npm token is stored anywhere, and npm attaches a provenance attestation. A pushed `vX.Y.Z` tag starts it; X.Y.Z is the version of the root package. Versions that are already on npm are skipped, so a release may contain only one of the two packages.

## One-time setup (maintainer)

1. Tell npm which workflow may publish, for **both** packages (npm >= 11.10, asks for 2FA), or do the same on npmjs.com under *Settings → Trusted publishing*:

   ```bash
   npm trust github advanced-client-fetch --repo ytahirkose/advanced-client-fetch --file release.yml --env npm --allow-publish
   npm trust github advanced-client-fetch-axios-adapter --repo ytahirkose/advanced-client-fetch --file release.yml --env npm --allow-publish
   ```
2. GitHub → Settings → Environments → `npm`: limit it to the tags `v*` and add yourself as required reviewer to approve every release.
3. After the first release with a provenance badge, set *Publishing access* of both packages to "Require two-factor authentication and disallow tokens".

## Each release

1. Bump the version in `package.json` (and in `packages/axios-adapter/package.json` when the adapter changed) and add the `CHANGELOG.md` section. `pnpm check-versions` lists every other file that still has the old version.
2. `pnpm verify` runs every check.
3. Push to `main` and wait for CI.
4. `git tag vX.Y.Z && git push origin vX.Y.Z`. The `build` job checks that the tag matches `package.json` and is on `main`, runs all checks without any publish permission and packs both tarballs; the `publish` job only publishes those files. A version with a suffix (`X.Y.Z-rc.1`) goes to the `next` tag. If publishing fails half-way, run the workflow again on the tag (*Run workflow*, or `gh workflow run release.yml --ref vX.Y.Z`).

Fallback: `scripts/publish.sh [--dry-run]` publishes from a maintainer machine (`npm login` with 2FA). Such versions have no provenance.

## Supported Node.js versions

`engines` is `>=18` and is not narrowed in a minor or patch release.

| Node | Status (Dec 2026) | How it is tested |
| :--- | :--- | :--- |
| 26 | Active LTS | Full CI (`pnpm verify`) |
| 24 | Maintenance LTS | Full CI; used for the build and release |
| 22 | Maintenance LTS | Full CI |
| 20, 18 | End of life | Smoke tests of the built packages |

Fixes are only guaranteed on supported Node lines; older lines also ship an unpatched `undici`.
