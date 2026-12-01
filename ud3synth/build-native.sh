#!/usr/bin/env bash
# Builds the synth wrapper natively (Linux/WSL, gcc) together with a test program that renders notes and prints pulse
# counts. The same sources (sources.sh) are compiled to WebAssembly by build.js.
# Usage: ud3synth/build-native.sh [path to the UD3 repo, default: ./UD3]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
UD3="$(cd "${1:-$HERE/../UD3}" && pwd)"
OUT="$HERE/build-native"
mkdir -p "$OUT"
source "$HERE/sources.sh"
CC="${CC:-gcc}"
objs=()
for src in "${SOURCES[@]}"; do
    obj="$OUT/$(echo "$src" | sed 's#[/ ]#_#g').o"
    "$CC" -std=gnu11 -O2 -g -w "${DEFINES[@]}" "${INCLUDES[@]}" -c "$src" -o "$obj"
    objs+=("$obj")
done
"$CC" -std=gnu11 -O2 -g -w "${INCLUDES[@]}" "$HERE/test/test_render.c" "${objs[@]}" -lm -o "$OUT/test_render"
echo "built $OUT/test_render"
