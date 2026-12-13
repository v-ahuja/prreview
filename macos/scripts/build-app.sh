#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root/app"
npm run build:native
cd "$root/macos"
swift build -c release
app="$root/macos/build/PR Review.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp .build/release/PRReview "$app/Contents/MacOS/PRReview"
cp -R .build/release/PRReview_PRReview.bundle "$app/Contents/Resources/"
cp Info.plist "$app/Contents/Info.plist"
codesign --force --deep --sign "${PR_REVIEW_SIGNING_IDENTITY:--}" "$app"
echo "$app"
