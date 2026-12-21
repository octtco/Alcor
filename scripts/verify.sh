#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

RUN_REGEN=0
RUN_ALL=0
for arg in "$@"; do
  case "$arg" in
    --regen) RUN_REGEN=1 ;;
    --all) RUN_ALL=1 ;;
    -h|--help)
      echo "Usage: ./scripts/verify.sh [--regen] [--all]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$RUN_REGEN" -eq 1 ]]; then
  echo "=== [verify] xcodegen generate ==="
  xcodegen generate
fi

echo "=== [verify] PersonalAgentMac (Release) ==="
xcodebuild \
  -project PersonalAgentCapture.xcodeproj \
  -scheme PersonalAgentMac \
  -configuration Release \
  CODE_SIGNING_ALLOWED=NO \
  build >/tmp/mori-apps-mac-release.log 2>&1 || {
    tail -n 60 /tmp/mori-apps-mac-release.log >&2
    exit 1
  }
echo "PASS PersonalAgentMac Release"

echo "=== [verify] PersonalAgentCompanion (iOS Simulator Debug) ==="
xcodebuild \
  -project PersonalAgentCapture.xcodeproj \
  -scheme PersonalAgentCompanion \
  -configuration Debug \
  -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO \
  build >/tmp/mori-apps-ios-debug.log 2>&1 || {
    tail -n 60 /tmp/mori-apps-ios-debug.log >&2
    exit 1
  }
echo "PASS PersonalAgentCompanion iOS Simulator Debug"

if [[ "$RUN_ALL" -eq 1 ]]; then
  echo "=== [verify] PersonalAgentCompanion (iOS Simulator Release) ==="
  xcodebuild \
    -project PersonalAgentCapture.xcodeproj \
    -scheme PersonalAgentCompanion \
    -configuration Release \
    -destination 'generic/platform=iOS Simulator' \
    CODE_SIGNING_ALLOWED=NO \
    build >/tmp/mori-apps-ios-release.log 2>&1 || {
      tail -n 60 /tmp/mori-apps-ios-release.log >&2
      exit 1
    }
  echo "PASS PersonalAgentCompanion iOS Simulator Release"
fi

rm -f /tmp/mori-apps-mac-release.log /tmp/mori-apps-ios-debug.log /tmp/mori-apps-ios-release.log
echo "ALL FRONTEND VERIFY GATES PASSED"
