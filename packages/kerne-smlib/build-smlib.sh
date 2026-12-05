#!/usr/bin/env bash
# Build SMLib and its SM_API layer (NVIDIA's usd-brep, third_party/usd-brep, fetched by third_party/pull.sh) as one
# static library, with oneTBB replaced by the serial stand-in in native/tbb/. Output: build/smlib-<target>/libsmlib.a.
#   T=wasm (default; Emscripten, -Os, WebAssembly exceptions as build.sh links) or T=native (the host's compiler, -O2,
#     for the probe and checks)
#   J=<parallel jobs> (default 4)
# Nothing is done when the library is fresh: built from the working tree's inputs (this script, native/tbb/, the pinned
# SMLib and Emscripten), by the record scripts/check-dist.ts keeps (scripts/fresh.sh; FORCE=1 rebuilds); else every
# object is compiled. Reproducible: the project's Emscripten, the objects archived
# in C collation (a glob's order by locale is the link's order, which changes the module), no absolute paths compiled
# in (-ffile-prefix-map), as OCCT's build.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")"
T=${T:-wasm}
J=${J:-4}
S=../../third_party/usd-brep/source
[ -d "$S/SMLib/src" ] || { echo "no SMLib source at $S: run third_party/pull.sh" >&2; exit 1; }
case $T in
  wasm)
    # The project's Emscripten (scripts/emsdk-env.sh), whatever emcc the shell has.
    . ../../scripts/emsdk-env.sh "$(cd ../.. && pwd)"
    CXX=em++; AR=emar; OPT=(-Os -fwasm-exceptions) ;;
  native) CXX=c++; AR=ar; OPT=(-O2) ;;
  *) echo "T must be wasm or native" >&2; exit 1 ;;
esac
B=build/smlib-$T
. ../../scripts/fresh.sh
if fresh "kerne-smlib smlib-$T" INPUTS; then exit 0; fi
rm -rf "$B/obj"
mkdir -p "$B/obj"
# -w: SMLib's sources warn heavily under clang; its own build silences most of them too.
# Each library's own inc/ first: both have a StdAfx.h, and SM_API's declares more.
FLAGS=(-std=c++17 "${OPT[@]}" -DNDEBUG -DNOMINMAX -DSM_API_EXPORTS -w -Inative
  "-ffile-prefix-map=$(cd ../.. && pwd)/=kerne/")
export CXX B S
export FLAGS_STR="${FLAGS[*]}"
ls "$S"/SMLib/src/*.cpp "$S"/SM_API/src/*.cpp | grep -v '/StdAfx\.cpp$' | xargs -P "$J" -n 1 sh -c '
  src=$1; o=$B/obj/$(basename $(dirname $(dirname $src)))_$(basename $src .cpp).o
  lib=$(basename $(dirname $(dirname $src)))
  if [ $lib = SM_API ]; then inc="-I$S/SM_API/inc -I$S/SMLib/inc"; else inc="-I$S/SMLib/inc -I$S/SM_API/inc"; fi
  $CXX $FLAGS_STR $inc -c "$src" -o "$o" || { echo "FAILED $src" >&2; exit 255; }' _
rm -f "$B/libsmlib.a"
$AR rcs "$B/libsmlib.a" "$B"/obj/*.o
record "kerne-smlib smlib-$T" "$INPUTS"
ls -la "$B/libsmlib.a"
