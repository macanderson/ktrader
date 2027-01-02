#!/bin/bash
# The app and the widgets for iPhone and Mac (apps/widget, Swift). It takes a Mac. Nothing is
# signed here: that needs the owner's Apple Account.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/widget"

echo "== The Mac app builds, and the tests pass"
xcodebuild test -project ktrader.xcodeproj -scheme ktrader \
  -destination platform=macOS CODE_SIGNING_ALLOWED=NO
echo "== The iPhone app builds"
xcodebuild build -project ktrader.xcodeproj -scheme ktrader \
  -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO
