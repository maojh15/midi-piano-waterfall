#!/bin/sh
# Convert PDF to uncompressed MusicXML using a user-installed, explicitly selected Audiveris.
# Keeps the .omr project so recognition errors can be corrected before importing.
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  printf 'Usage: AUDIVERIS_BIN=/path/to/audiveris %s input.pdf [new-output-directory]\n' "$0" >&2
  exit 2
fi
if [ -z "${AUDIVERIS_BIN:-}" ] || [ ! -x "$AUDIVERIS_BIN" ]; then
  printf 'Set AUDIVERIS_BIN to your verified Audiveris executable.\n' >&2
  printf 'Official downloads: https://github.com/Audiveris/audiveris/releases\n' >&2
  exit 2
fi

input=$1
output=${2:-"${input%.*}-omr"}
if [ ! -f "$input" ]; then
  printf 'PDF not found: %s\n' "$input" >&2
  exit 2
fi
if [ -e "$output" ]; then
  printf 'Refusing to overwrite existing output path; choose a new directory: %s\n' "$output" >&2
  exit 2
fi
mkdir "$output"

status=0
"$AUDIVERIS_BIN" -batch -transcribe -save -export \
  -constant org.audiveris.omr.sheet.BookManager.useCompression=false \
  -output "$output" -- "$input" || status=$?
if [ "$status" -ne 0 ]; then
  printf 'Audiveris exited with status %s; only newly generated MusicXML counts as success.\n' "$status" >&2
fi

count=$(find "$output" -maxdepth 1 -type f \( -name '*.xml' -o -name '*.musicxml' \) -size +0c | wc -l | tr -d ' ')
if [ "$count" -ne 1 ]; then
  printf 'Expected one new uncompressed MusicXML file, found %s. Output kept for correction: %s\n' "$count" "$output" >&2
  printf 'Do not concatenate multiple movement exports; choose or export exactly one score.\n' >&2
  exit 1
fi
xml=$(find "$output" -maxdepth 1 -type f \( -name '*.xml' -o -name '*.musicxml' \) -size +0c -print -quit)
if ! grep -q '<score-partwise' "$xml"; then
  printf 'Generated XML is not a supported score-partwise document: %s\n' "$xml" >&2
  exit 1
fi
if [ "$status" -ne 0 ]; then
  printf 'Generated files were kept for inspection, but recognition failed. Output: %s\n' "$output" >&2
  exit "$status"
fi
printf 'MusicXML (automatic OMR, proofreading required): %s\n' "$xml"
printf 'Audiveris project and other diagnostics kept in: %s\n' "$output"
