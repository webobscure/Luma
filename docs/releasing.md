# Publishing an application update

Cure Voicer updates from the public `webobscure/curekey` GitHub Releases
feed. A release is published atomically only after both platform jobs complete.
Stable releases require signatures; explicitly marked beta releases are built
unsigned for manual testing. Every release contains the installers, checksums
and electron-updater metadata (`latest-mac.yml`, `latest.yml` and blockmaps).

## One-time repository configuration

Add these GitHub Actions repository secrets:

- `MACOS_CSC_LINK` and `MACOS_CSC_KEY_PASSWORD` — Developer ID Application P12;
- `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` — App Store Connect
  notarization key;
- `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` — Authenticode PFX.

Protect release tags and limit secret access to maintainers. The workflow fails
without credentials; it never publishes an unsigned production update.

## Publish a patch

Start from a clean, validated `main` branch:

```bash
git switch main
git pull --ff-only
npm ci
npm run check
npm version patch
git push origin main --follow-tags
```

Use `npm version minor` or `npm version major` when appropriate. `npm version`
updates `package.json` and `package-lock.json`, creates a release commit and a
matching `v<version>` tag. The release workflow rejects a tag that does not
exactly match both package files.

The tag starts **Signed desktop release**. Its final job creates a stable GitHub
Release only after:

1. macOS signing, notarization, Gatekeeper validation and packaged smoke launch;
2. Windows Authenticode verification and packaged smoke launch;
3. checks, E2E tests, checksums and both updater metadata files.

Installed signed clients then discover the new version automatically. For a
manual test, open **Settings → Clipboard & data → Check for updates**.

## Unsigned beta for manual testing

A prerelease version containing `-beta.` can be published without signing
credentials. The workflow explicitly disables certificate auto-discovery and
notarization for this path, so an empty or partially configured signing secret
cannot break or accidentally sign the beta. It includes both macOS and Windows
artifacts but is deliberately excluded from the trusted automatic-update
channel:

```bash
npm version 0.1.1-beta.1
git push origin main --follow-tags
```

Users must download and install the beta manually. Stable tags without a hyphen
remain fail-closed and require all macOS and Windows signing secrets.

## Rollback

Do not replace release files or point clients to an older version. Fix the
problem, increment the patch version and publish another signed release. This
keeps settings and future database migrations forward-only.
