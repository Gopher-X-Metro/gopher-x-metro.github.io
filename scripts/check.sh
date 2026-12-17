#!/usr/bin/env bash
# Fast checks; CI runs this on every PR. Needs public/gtfs built first (see AGENTS.md).
set -euo pipefail
cd "$(dirname "$0")/.."
npx tsc --noEmit
npm run test-itinerary
npm run build
