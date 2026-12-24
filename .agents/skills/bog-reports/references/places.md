# Places and the map

| Part | File |
|---|---|
| which town a payment gets, totals per town, areas, the calendar's days | `src/core/places.ts` |
| finding the ledger's towns in statement text, distances, country names | `src/core/gazetteer.ts` |
| Top places, the calendar and the map's card | `src/ui/places.ts` |
| the globe | `src/ui/globe.ts`, the only file that may import MapLibre |

Towns are entries in the ledger's `places`: name, country, optional region,
coordinates, and other names that statements print, such as a truncated one. The
user edits them on the Organize page. A payment in a town that isn't there has no
place; add the town rather than a special case in code.

## Which town a payment gets

`paymentPlaces` takes the first that applies:

| Order | Source | Example |
|---|---|---|
| 1 | the town the statement prints for the merchant | `merchant.town` of a card payment |
| 2 | a known town named in the payment's text | `Bar Centrale Zurich` |
| 3 | the one town of that day's other payments from the same bank | a bar without a town, between two shops in Rome |
| 4 | the one town this merchant is known in | a shop that printed its town another time |
| 5 | the trip's destination, if its name is a known town | trip "Lisbon", unless its stops are 30 km or more apart |

- Only 1 and 2 are evidence. A town found by 3 to 5 never places another payment.
- No place at all: payments to people, transfers, fees, web addresses, and the
  categories in `placelessCategories` (rent, phone, subscriptions, insurance, investments).

The Place setting of a business overrides this:

| Setting | `location` | Effect |
|---|---|---|
| Where it was paid | none | the table above |
| On the way | `transit` | its town shows, but places no other payment (tolls, stations) |
| Head office | `office` | the town it prints is ignored, since it is always the same |
| No place | `remote` | online, or booked ahead |

## Areas, calendar and map

- An area is the towns within 30 km of an anchor town in the same country.
  Anchors are chosen over the **whole** ledger (`placeOrder`), not the period on
  screen; otherwise the same town would change area from month to month.
- The calendar shows the town with the most direct purchases that day, then the
  most spending. It leaves out on-the-way payments and those placed only by a trip.
- The map goes from countries to regions, areas and towns as it zooms in
  (`mapZoomLevels`).
- Tiles come from `maps/` on the user's own server. Without them the globe shows
  the country borders that ship with the app. **Never load tiles, fonts or
  geocoding from another site**: each request would tell it where the user spends money.
  `scripts/fetch-maps.sh` downloads every region at one detail for the same reason.
