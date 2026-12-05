#!/usr/bin/env bash
# Build the OCCT tessellation backend: compile native/occt_tess.cpp (the wrapper) and native/occt_build.cpp (the
# native route's builder) and link them against OCCT's static toolkits,
# built for Emscripten with -Os by build-occt.sh (which lists the build's gotchas), with its list of our OCCT patches
# compiled in (occt_patches(), named in the backend's version). Output: dist/kerne_occt.mjs and dist/kerne_occt.wasm.
#   B=<OCCT build dir>  default build/occt-Os
set -e
# Globs sort by the locale's collation (the libraries' link order, the patches' order), which changes the module.
export LC_ALL=C
cd "$(dirname "$0")"
# The project's Emscripten (scripts/emsdk-env.sh), whatever emcc the shell has.
. ../../scripts/emsdk-env.sh "$(cd ../.. && pwd)"
B=${B:-build/occt-Os}
. ../../scripts/fresh.sh
[ -d "$B/include/opencascade" ] || { echo "no OCCT build at $B: run build-occt.sh" >&2; exit 1; }
LIBS=("$B"/lin32/clang/lib/lib*.a)
mkdir -p dist build
# Nothing to do when the module is fresh: built from the working tree's inputs, by its record beside it, which
# scripts/check-dist.ts keeps (npm test refuses a module older than its sources; FORCE=1 rebuilds). Linked against
# another OCCT build (B), it's left unrecorded.
INPUTS=
if [ "$B" = build/occt-Os ]; then
  if fresh kerne_occt.wasm INPUTS; then exit 0; fi
else rm -f dist/kerne_occt.wasm.inputs; fi
EXPORTS='["_occt_tessellate","_occt_positions","_occt_normals","_occt_num_vertices","_occt_indices",'\
'"_occt_num_indices","_occt_faces","_occt_num_faces","_occt_diag","_occt_free","_occt_set_mesh_options",'\
'"_occt_edge_positions","_occt_num_edge_points","_occt_edges","_occt_edge_angles","_occt_num_edges",'\
'"_occt_curve_positions","_occt_num_curve_points","_occt_curves","_occt_num_curves","_occt_points",'\
'"_occt_point_ids","_occt_num_points","_occt_patches","_occt_measures","_occt_num_measures",'\
'"_occt_set_measures","_occt_outline_positions","_occt_tessellate_model",'\
'"_occt_num_outline_points","_occt_outlines","_occt_num_outlines","_occt_ids_u32","_malloc","_free"]'
# The patches the libraries were built with, comma-separated (build-occt.sh writes them; none before it did).
PATCHES=$(paste -sd, - < "$B/patches.txt" 2>/dev/null || true)
# -DNo_Exception as OCCT's release libraries are built (BUILD_RELEASE_DISABLE_EXCEPTIONS): its headers' inline checks
# (a zero gp_Dir2d, an index out of range) then behave in our code as in OCCT's, and the linker can't pick between
# two differing copies of an inline function.
for f in occt_tess occt_build; do
  em++ -Os -fwasm-exceptions -std=c++17 -DNo_Exception -I"$B/include/opencascade" -I../cad-brep/include \
    -DOCCT_PATCHES="\"$PATCHES\"" -c native/$f.cpp -o build/$f.o
done
em++ -Os -fwasm-exceptions build/occt_tess.o build/occt_build.o -Wl,--start-group "${LIBS[@]}" -Wl,--end-group \
  -o dist/kerne_occt.mjs \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=occtTess -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sSTACK_SIZE=4MB \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8","HEAPF32","HEAPU32","HEAPF64","UTF8ToString"]'
ls -la dist/kerne_occt.wasm dist/kerne_occt.mjs
[ -z "$INPUTS" ] || record kerne_occt.wasm "$INPUTS"
