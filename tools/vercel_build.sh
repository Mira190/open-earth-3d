#!/usr/bin/env bash
# Vercel's build (vercel.json buildCommand): nothing is compiled. It leaves the city films out of the deployment,
# makes the scripts and models smaller to send (tools/slim.mjs), puts versions in their addresses so that browsers keep
# them (tools/version_urls.mjs; the site is the same without either) and writes
# web/version.json for the title screen (the release reads as the VERSION and the commit, as GitHub Pages' reads as the
# VERSION and the run number: .github/workflows/pages.yml).
# A script, not a line in vercel.json: Vercel refuses a buildCommand longer than 256 characters.
set -eu
cd "$(dirname "$0")/.."
find web/data \( -name '*.mp4' -o -name '*.webm' \) -delete
node tools/slim.mjs web || echo 'slim: published as written'
node tools/version_urls.mjs web || echo 'version_urls: published without versions'
v=$(tr -d '[:space:]' < VERSION)
c=${VERCEL_GIT_COMMIT_SHA:-}
printf '{"version":"%s","release":"%s+%.7s","commit":"%s","built":"%s"}' "$v" "$v" "$c" "$c" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > web/version.json
