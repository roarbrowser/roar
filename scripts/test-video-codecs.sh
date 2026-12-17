#!/bin/bash
# Codec matrix (H.264 via VideoToolbox, VP8/VP9/AV1, AAC; HEVC off) in a headless scratch Roar
# (needs a build, ffmpeg). Headless: a background app's window is occluded, and an occluded
# page's video is paused to save power before it ever paints a frame.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
HEADLESS=1 exec node "$root/tests/video_codecs_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
