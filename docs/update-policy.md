# Update security and rollout policy

Automatic update installation is automatically disabled in an unsigned or
development build.
`SignedUpdateService` first verifies the current `.app` with `codesign` or the
Windows executable with `Get-AuthenticodeSignature`; it never contacts the feed
unless that check succeeds. Signed builds honor the user's update switch.

## Trust requirements

- macOS DMG/ZIP and every nested executable are Developer ID signed and the app
  is notarized/stapled.
- Windows NSIS/portable artifacts are Authenticode-signed with the pinned Cure
  Voicer publisher identity.
- Update metadata is produced by the same protected GitHub release workflow;
  renderer code cannot provide a feed URL.
- The updater rejects downgrades and a package whose platform signature or
  expected publisher does not validate.
- Secrets used for signing/notarization exist only in protected CI secrets.

## Delivery

`electron-builder.yml` fixes the feed to the public GitHub repository; renderer
code cannot change it. `release.yml` builds both platforms before one publish
job creates the release. Alongside the DMG, ZIP and Windows executables it
publishes `latest-mac.yml`, `latest.yml` and differential-download blockmaps.
The updater checks on startup and every six hours, downloads automatically and
requires a visible restart/install action. A manual check is also available in
settings and the tray.

Unsigned local builds present a link to GitHub Releases rather than contacting
the automatic-update feed. Windows users should install the NSIS `setup.exe`;
portable builds remain a manual-update distribution.

Prerelease tags containing a hyphen may publish unsigned macOS and Windows
artifacts for explicit manual testing. Stable tags fail unless both platform
signatures and macOS notarization verify. Signed stable clients do not opt into
the prerelease channel automatically.

## Rollout

1. Publish to an internal channel and run the manual macOS/Windows matrix.
2. Release to 10% of opted-in clients for at least 24 hours.
3. Increase to 50%, then 100%, only while crash, launch and migration health stay
   within the release threshold.
4. Never roll back by serving a lower version. Publish a new signed patch that
   reverses the faulty change and preserves forward-only SQLite migrations.

Update checks expose a user-visible disable switch and use no dictated text,
clipboard data or application identity. The lifecycle, signed-build guard,
download progress, error redaction and install gate have unit coverage. Feed
coordinates are build-time GitHub configuration and cannot be supplied by a
renderer.
