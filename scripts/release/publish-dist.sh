#!/usr/bin/env bash
# Publish the built dist/ to the two releases the host site reads:
#   latest-dist   the rolling build of main, kept exactly as it was
#   v<next>       one rolling draft for the next version, kept on every main push
# Each gets the same three assets:
#   webpc-dist.tar.gz         dist/ (pc/ and third-party/ only; the root redirect is for local preview)
#   webpc-dist.tar.gz.sha256  its checksum, verified by the host before extracting
#   webpc-build.json          the commit, the build time and the version (the draft's, next to commit and builtAt)
# The draft's version comes from the conventional commits since the last published tag
# (scripts/release/versions.mjs): any type! subject or BREAKING CHANGE in a body is a
# major, any feat a minor, else a patch. With no published tag the version is v0.1.0.
# Needs GH_TOKEN with contents: write. Usage: scripts/release/publish-dist.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
test -d dist/pc || { echo "publish-dist: run npm run build first" >&2; exit 1; }
sha=$(git rev-parse HEAD)
version=$(node scripts/release/versions.mjs next)
printf '{"commit":"%s","builtAt":"%s","version":"%s"}\n' "$sha" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$version" > webpc-build.json
tar -czf webpc-dist.tar.gz -C dist pc third-party
sha256sum webpc-dist.tar.gz | cut -d' ' -f1 > webpc-dist.tar.gz.sha256

# --- latest-dist: the rolling build, unchanged ---------------------------------
if ! gh release view latest-dist --repo "$GITHUB_REPOSITORY" > /dev/null 2>&1; then
  gh release create latest-dist --repo "$GITHUB_REPOSITORY" --title "Latest WebPC build" --notes "Rolling build of main. Download webpc-dist.tar.gz and check it against webpc-dist.tar.gz.sha256." --latest=false
fi
gh release upload latest-dist webpc-dist.tar.gz webpc-dist.tar.gz.sha256 webpc-build.json --repo "$GITHUB_REPOSITORY" --clobber
gh release edit latest-dist --repo "$GITHUB_REPOSITORY" --notes "Rolling build of main at ${sha}. Download webpc-dist.tar.gz and check it against webpc-dist.tar.gz.sha256."

# --- the versioned draft: one for the next version, refreshed on every push ----
# The draft is found and moved by its release id, never by tag: a draft can share its tag with a
# published release, and a tag lookup returns the published one. That retagged the published
# v0.1.0 as v0.3.0 and replaced its files (2026-12-09), so a published release is never touched.
node scripts/release/versions.mjs notes > webpc-release-notes.md
releases="repos/$GITHUB_REPOSITORY/releases"
if gh api "$releases/tags/$version" > /dev/null 2>&1; then
  echo "publish-dist: $version is already a published release; refusing to change it" >&2
  exit 1
fi
draft_id=$(gh api "$releases" --jq '[.[]|select(.draft)][0].id // empty')
if [ -n "$draft_id" ]; then
  # Move the draft to this version (a feat or breaking change may have landed since it was cut).
  gh api -X PATCH "$releases/$draft_id" -f tag_name="$version" -f name="$version" -f target_commitish="$sha" > /dev/null
else
  gh release create "$version" --repo "$GITHUB_REPOSITORY" --draft --title "$version" --target "$sha" --notes-file webpc-release-notes.md
fi
# By tag from here on: only the draft carries $version (checked above), and gh finds drafts by tag.
gh release upload "$version" webpc-dist.tar.gz webpc-dist.tar.gz.sha256 webpc-build.json --repo "$GITHUB_REPOSITORY" --clobber
gh release edit "$version" --repo "$GITHUB_REPOSITORY" --target "$sha" --notes-file webpc-release-notes.md
echo "published latest-dist and draft ${version} for ${sha} ($(du -h webpc-dist.tar.gz | cut -f1))"
