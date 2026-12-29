#!/bin/sh
# Downloads the globe's map into maps/ of the data folder: land cover, water, borders and names from Protomaps (OpenStreetMap), and the
# label fonts. Every area is fetched at the same detail, so the download reveals no location.
set -eu
cd "$(dirname "$0")/.."
maps=${DATA_DIR:-data}/maps

if ! command -v pmtiles >/dev/null 2>&1; then
  echo "Install the pmtiles tool first: brew install pmtiles" >&2
  exit 1
fi

# Label fonts first: Latin, Latin Extended, and punctuation cover the English names the globe shows.
assets=https://raw.githubusercontent.com/protomaps/basemaps-assets/main/fonts
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic"; do
  mkdir -p "$maps/assets/fonts/$font"
  for range in 0-255 256-511 8192-8447; do
    curl -fsS -o "$maps/assets/fonts/$font/$range.pbf" "$assets/$(printf %s "$font" | sed 's/ /%20/g')/$range.pbf"
  done
done

build=$(curl -fsS https://build-metadata.protomaps.dev/builds.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).at(-1).key))')
echo "Basemap from Protomaps build $build (about 190 MB)"
# Through a temporary file, so the running app never reads half of one.
pmtiles extract "https://build.protomaps.com/$build" "$maps/basemap.pmtiles.tmp" --maxzoom=7
mv "$maps/basemap.pmtiles.tmp" "$maps/basemap.pmtiles"
echo "Done. Reload the app if it is open."
