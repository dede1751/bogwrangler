#!/bin/sh
# Downloads the globe's physical map into maps/: land, water and borders from Protomaps (OpenStreetMap), relief from
# Mapterhorn, and the label fonts. Every area is fetched at the same detail, so the download reveals no location.
set -eu
cd "$(dirname "$0")/.."

if ! command -v pmtiles >/dev/null 2>&1; then
  echo "Install the pmtiles tool first: brew install pmtiles" >&2
  exit 1
fi

# Label fonts first: Latin, Latin Extended, and punctuation cover the English names the globe shows.
assets=https://raw.githubusercontent.com/protomaps/basemaps-assets/main/fonts
for font in "Noto Sans Regular" "Noto Sans Medium" "Noto Sans Italic"; do
  mkdir -p "maps/assets/fonts/$font"
  for range in 0-255 256-511 8192-8447; do
    curl -fsS -o "maps/assets/fonts/$font/$range.pbf" "$assets/$(printf %s "$font" | sed 's/ /%20/g')/$range.pbf"
  done
done

# Each map goes to a temporary file first, so the running app never reads half of one.
extract() {
  pmtiles extract "$1" "maps/$2.tmp" --maxzoom="$3"
  mv "maps/$2.tmp" "maps/$2"
}
build=$(curl -fsS https://build-metadata.protomaps.dev/builds.json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).at(-1).key))')
echo "Basemap from Protomaps build $build (about 190 MB)"
extract "https://build.protomaps.com/$build" basemap.pmtiles 7
# Relief tiles are 512 pixels wide, so zoom 6 matches the basemap's detail (about 280 MB).
echo "Relief from Mapterhorn (about 280 MB)"
extract https://download.mapterhorn.com/planet.pmtiles terrain.pmtiles 6
echo "Done. Restart the app if it was running without maps: docker compose up -d"
