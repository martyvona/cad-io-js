#!/usr/bin/env bash
# npm test's first step: the C++ test binaries of cad-geom, cad-oracle and tess-kerne built (build.sh test-build,
# nothing to do when they're fresh), so the package tests run every C++ case of the working tree, never old binaries'
# cases or none. Needs what building them needs: the pinned Emscripten, Eigen, a host C++ compiler (README.md).
set -euo pipefail
cd "$(dirname "$0")/.."
for p in cad-geom cad-oracle tess-kerne; do packages/$p/build.sh test-build; done
