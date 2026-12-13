#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
app="$root/macos/build/PR Review.app"
open "$app"
for attempt in {1..10}; do
  if pgrep -x PRReview >/dev/null; then
    # Check that the app remains alive after its first SwiftUI render.
    sleep 2
    pgrep -x PRReview >/dev/null
    osascript -e 'tell application "PR Review" to quit'
    echo 'Packaged app launched and quit successfully.'
    exit 0
  fi
  sleep 1
done
echo 'Packaged app did not launch.' >&2
exit 1
