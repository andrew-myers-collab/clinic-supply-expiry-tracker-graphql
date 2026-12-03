# clinic-supply-expiry-tracker-graphql

[![ci](https://github.com/andrew-myers-collab/clinic-supply-expiry-tracker-graphql/actions/workflows/ci.yml/badge.svg)](https://github.com/andrew-myers-collab/clinic-supply-expiry-tracker-graphql/actions/workflows/ci.yml)

A GraphQL port of the Python tool `clinic-supply-expiry-tracker`.

A free clinic holds donated and bought supplies with expiry dates. Expired items stay on shelves, and newer lots get used first by mistake. This tool records supply lots with their expiry dates, lists what is expired or expiring, and gives a use-first order for each item. Here the interface is a GraphQL schema (`schema.graphql`) with Node 22 resolvers and one JSON store file. The rules, rule IDs (CSE001 to CSE014), text output, and exit codes are the same as the original.

This tool tracks dates. It gives no clinical advice and does not say a product is safe after its date. Follow your medical director and the supplier labels for every expiry decision.

## Quick start

Needs Node 22. One dependency (`graphql`, exact version in `package-lock.json`).

```
npm ci
npm run demo        # the demo of the original, same text
npm test            # node --test
```

Real use. The store is `clinicsupply.json` unless you give `--store`. Give `--today` for repeatable answers.

```
node bin/run.js --today 2026-06-01 --query 'mutation { addLot(input: {item: "Gauze pads 4x4", lot: "G123", expiry: "2027-02-28", qty: 40, shelf: "B2"}) { lines } }'
node bin/run.js --today 2026-06-01 --query '{ expiring { lines } }'
node bin/run.js --today 2026-06-01 --query '{ useFirst(shelf: "B2") { lines } }'
node bin/run.js --today 2026-06-01 --query 'mutation($q: Int!) { useStock(item: "gauze pads 4x4", qty: $q) { taken { lotCode qty } lines } }' --variables '{"q": 5}'
node bin/serve.js --port 4000      # POST http://127.0.0.1:4000/graphql with {"query": ..., "variables": ...}
```

Queries: `expiring(windows)`, `expired`, `useFirst(shelf)`, `useFirstSummary`, `stock`, `exportCsv`. Mutations: `addLot`, `useStock`, `discardLot`, `importCsv`. Every field has a description in `schema.graphql`. The documents in `tests/queries/` are working examples.

Exit codes of `bin/run.js`: 0 ok; 1 the report found expired stock, a use was short, an import skipped rows, or the stock check failed; 2 usage error, rule error, or bad file. The exit code does not depend on the fields you select.

## Sample output

Real output of `npm run demo` (shortened here). It is the same, byte for byte, as the demo of the original:

```
Clinic supplies, today Jun 01, 2026
Demo Free Clinic. All data is synthetic.
Import: 38 rows loaded, 1 skipped.
  Line 21: CSE004: '2026-02-30' is not a real calendar date. Write it as YYYY-MM-DD or YYYY-MM.

EXPIRED  Cotton balls        lot CB1   shelf B1  6   expired 152 days ago
EXPIRED  Wound dressing 2x2  lot WD1   shelf B2  18  expired 22 days ago
EXPIRED  Saline flush        lot S77   shelf F1  25  expired 12 days ago
TODAY    Alcohol swabs       lot A9    shelf B1  10  expires today
SOON30   Gauze pads 4x4      lot G101  shelf B2  40  29 days left
...
USE FIRST  Gauze pads 4x4: lot G101 (Jun 30) before lot G123 (Feb 28, 2027) before lot G140 (Jan 31, 2028)
...
This list shows dates only. A supply lead decides what to do with each item.
```

A rule error from `bin/run.js` (exit code 2):

```
{
  "errors": [
    {
      "message": "Give a reason with --reason. The reason 'expired' is only the default for an expired lot.",
      "locations": [ { "line": 1, "column": 12 } ],
      "path": [ "discardLot" ],
      "extensions": { "code": "CSE003", "exitCode": 2 }
    }
  ],
  "data": null
}
```

## Rules (same as the original)

- First-expired-first-out: the earlier expiry comes first; no expiry comes last; then the earlier received date, then the lot code, then the lot id. Lots with quantity 0 are skipped.
- `useStock` never takes from an expired lot and reports how many it left alone (CSE001). If the stock in date is too small, it takes nothing (CSE002, exit code 1). A lot that expires today can still be used.
- Groups: EXPIRED (days left below 0), TODAY (0), SOON<n> (the smallest window that fits; default 30, 60, 90). Rows sort by expiry date, item name, and lot code.
- `useFirst` lists items with more than one lot in date, sorted by shelf. `useSoon` marks 30 days or less.
- Expiry is `YYYY-MM-DD`, `YYYY-MM` (the last day of the month), or `none`. More than 15 years away needs `confirmFar` (CSE006).
- Same item, lot code, and expiry adds to the existing lot. Item names ignore letter case and extra spaces.
- `discardLot` needs a reason unless the lot is expired. `stock` checks that each lot quantity equals the sum of its moves (CSE010).

## Design notes

- `schema.graphql` is the interface. `src/api.js` builds it with `buildSchema` and resolves the root fields from one object. There is no web framework; `src/server.js` uses `node:http` and binds 127.0.0.1 only.
- The logic is in small modules with no GraphQL in them: `dates.js`, `fefo.js` (the one sort rule that the reports and `useStock` share), `store.js`, `csv.js`, `reports.js`.
- Each report and result has a `lines` field with the exact text of the original, and typed fields (rows, counts, dates as ISO text) for programs.
- A rule failure is a `CseError` with `extensions = { code, exitCode }`. GraphQL copies `extensions` into the error it returns.
- Each mutation loads the store, changes it, and saves it only when no rule failed. The file is written to a temporary name and then renamed. An import loads each good row and skips each bad row, like the original.
- "Today" is an input (`--today`, or the `today` option of the server), so tests repeat.
- The `adjust` move is in `store.js` with tests, but no mutation exposes it, the same as the original.

## Golden files and tests

`golden/make_golden.py` runs the original Python tool on synthetic data and writes five cases (`demo`, `writes`, `later-today`, `import-rules`, `leap-day`) as `input.json` and `expected.json`, plus the original demo text. The original prints text only, so the script takes its JSON fields from the original's own functions and its `lines` from the original command output. It also writes `data/demo_lots.csv` and `data/demo-seed.json`. To make them again, with the original in a folder next to this one:

```
python golden/make_golden.py ../clinic-supply-expiry-tracker
```

`node --test` runs every golden step as one test and compares the GraphQL result with the expected JSON (all numbers are whole numbers, so no rounding applies). Other tests cover dates, FEFO order, the CSV reader, the store, `bin/run.js` exit codes, the HTTP server on port 0, the demo text, and the schema descriptions.

## Differences from the original

- Interface: GraphQL queries and mutations instead of the `clinicsupply` subcommands. Rule errors are GraphQL errors with `extensions.code` = the rule ID. Error texts are the same as the original, so some still name the original options (for example `--reason`, `--confirm-far`).
- Storage: one JSON file instead of SQLite. There is no `init` command; the first write makes the file. A missing file reads as an empty store.
- `importCsv` takes the CSV text, not a file path, so the server never reads a path from a request. Bad UTF-8 in a file (CSE014 in the original) cannot happen with a GraphQL string.
- `exportCsv` returns the CSV text; it does not write `DIR/lots.csv`.
- Quantities are GraphQL `Int`, so a text quantity such as `abc` is a GraphQL validation error, not CSE005. In CSV import, quantities are text and CSE005 applies as in the original.
- Move records keep the date only, not the clock time.
- `useFirstSummary` is a query. In the original it is only part of the demo.
- Item names match without letter case for ASCII letters only (the same as SQLite NOCASE). The shelf filter uses JavaScript lower case instead of Python casefold; they differ only for a few non-ASCII letters.

## Limits

- No patient data, no medication dispensing, no ordering, no temperature logs, no network except the local server.
- No clinical decisions. The tool lists dates. A supply lead decides what to do with each item.
- One user at a time. There is no file lock; two writers at the same time can lose a change.
- The server has no authentication. It binds 127.0.0.1 only. Do not put it on a network.
- No standard is claimed. First-expired-first-out is a general stock rotation practice.

All data is synthetic. The demo clinic and every item, lot, and shelf are made up.

## License

MIT. See `LICENSE`.
