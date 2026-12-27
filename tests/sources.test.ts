import { test } from "node:test";
import assert from "node:assert/strict";
import { addStatements, changes, collisions, coverageGaps, documentBlob, entries, matchFeed, merge, type Format, type Parsed } from "../src/core/sources";
import { allTransactions, balanceOn, joinMovements, removeOrphanedEdits, sourceIssues } from "../src/core/ledger";
import { emptyLedger, type Ledger } from "../src/core/model";
import { labels } from "./fixtures";

const account = "intesa:1000/00012345:EUR";
const doc = (id: string, format: Format, generated: string, [from, to]: [string, string], observations: Partial<Parsed>[]) =>
  documentBlob({ id, format, filename: id, generated, coverage: [{ account, from, to }] },
    [{ id: account, institution: "intesa", currency: "EUR", kind: "current", identifiers: [] }],
    observations.map((o, i) => ({ entry: "", seen: [{ document: id, position: `row ${i + 1}` }], account, amount: -1000,
      kind: "payment", dates: { value: "2026-01-03" }, description: "Bar Centrale Roma", ...o })));

test("feed matches stay within one account and amount, even with a shared PayPal code", () => {
  const [payment] = entries(doc("feed", "intesa-api", "2026-01-31", ["2026-01-01", "2026-01-31"], [{ entry: "fed", ids: { paypal: "code" } }]));
  const stated = [{ ...payment, entry: "a", account: "other" }, { ...payment, entry: "b", amount: 1000 }, { ...payment, entry: "c" }];
  assert.deepEqual([...matchFeed([payment], stated)], [["fed", "c"]]);
});

test("A later export and a quarterly merge field by field, idempotently and in any order", () => {
  const january = doc("january", "intesa-xlsx", "2026-01-31", ["2026-01-01", "2026-01-31"], [{ entry: "a", category: "Altre uscite" }]);
  const february = doc("february", "intesa-xlsx", "2026-02-28", ["2026-01-01", "2026-02-28"], [
    { entry: "a", description: "Bar Centrale Roma Pagamento", merchant: { name: "Bar Centrale", town: "Roma" } },
    { entry: "b", amount: -500, dates: { value: "2026-02-02" } }]);
  const quarterly = doc("quarterly", "intesa-pdf", "2026-04-01", ["2026-01-01", "2026-03-31"], [
    { entry: "a", description: "Pagamento effettuato con carta", dates: { value: "2026-01-03", booked: "2026-01-05", started: "2026-01-03T15:45" } }]);
  const merged = merge(january, february, quarterly);
  assert.deepEqual(merge(quarterly, february, january), merged);
  assert.deepEqual(merge(merged, february), merged);

  // The older export's category stays, and where the exports differ the newer one wins.
  const live = merged.observations["a|intesa-xlsx"];
  assert.deepEqual([live.category, live.description, live.merchant?.town], ["Altre uscite", "Bar Centrale Roma Pagamento", "Roma"]);
  assert.deepEqual(live.seen.map((s) => s.document), ["february", "january"]);

  const update = changes(merge(january), merge(january, february));
  assert.deepEqual(update.enriched.map((e) => e.fields), [["merchant.name", "merchant.town"]]);
  assert.deepEqual(update.changed.map(({ field, from, to }) => [field, from, to]), [["description", "Bar Centrale Roma", "Bar Centrale Roma Pagamento"]]);

  const payment = entries(merged).find((e) => e.entry === "a")!;
  assert.deepEqual(payment.formats, ["intesa-pdf", "intesa-xlsx"]);
  assert.deepEqual([payment.description, payment.dates.started, payment.merchant?.town], ["Pagamento effettuato con carta", "2026-01-03T15:45", "Roma"]);
  assert.deepEqual(changes(merge(january, february), merged).enriched[0].fields, ["dates.booked", "dates.started"]);
});

test("A field the newest report lacks comes from the newer of the older reports, in any merge order", () => {
  const report = (id: string, generated: string, category?: string) => doc(id, "intesa-xlsx", generated, ["2026-01-01", "2026-01-31"], [{ entry: "a", category }]);
  const [january, february, march] = [report("january", "2026-01-31", "Old"), report("february", "2026-02-28", "Newer"), report("march", "2026-03-31")];
  const expected = merge(january, february, march);
  for (const blob of [merge(march, january, february), merge(merge(january, march), february), merge(february, merge(march, january))])
    assert.deepEqual(blob, expected);
  assert.equal(expected.observations["a|intesa-xlsx"].category, "Newer");
  assert.equal(expected.observations["a|intesa-xlsx"].fieldSources?.category, "february");
});

test("A file goes once a newer one of its format covers its days and lists all it did, unless a detail comes only from it", () => {
  const export_ = (id: string, generated: string, from: string, ...rows: Partial<Parsed>[]) => {
    const blob = doc(id, "ubs-csv", generated, [from, generated], rows);
    blob.balances = { [`${account}|${generated}`]: { amount: 0, documents: [id] } };
    return blob;
  };
  const a = { entry: "a" }, b = { entry: "b", amount: -500, dates: { value: "2026-02-02" } };
  const january = export_("january", "2026-01-31", "2026-01-01", a), february = export_("february", "2026-02-28", "2026-01-01", a, b);
  const originals = structuredClone([january, february]);
  const kept = (...files: ReturnType<typeof doc>[]) => Object.keys(addStatements(files[0], files.slice(1)).documents).sort();
  assert.deepEqual(addStatements(january, [february]), february);
  assert.deepEqual(addStatements(february, [january]), february);
  assert.deepEqual([january, february], originals);
  assert.deepEqual(kept(january, export_("february", "2026-02-28", "2026-02-01", a, b)), ["february", "january"], "it starts later");
  assert.deepEqual(kept(january, export_("february", "2026-02-28", "2026-01-01", b)), ["february", "january"], "it lacks a payment");
  assert.deepEqual(kept(export_("january", "2026-01-31", "2026-01-01", { ...a, category: "Food" }), february), ["february", "january"], "it lacks a detail");
  assert.deepEqual(kept(january, doc("february", "ubs-card-csv", "2026-02-28", ["2026-01-01", "2026-02-28"], [a, b])), ["february", "january"], "another format");
});

test("Collisions and coverage gaps are reported, and an alias joins two IDs for one movement", () => {
  const january = doc("january", "intesa-xlsx", "2026-01-31", ["2026-01-01", "2026-01-31"], [{ entry: "a" }]);
  const march = doc("march", "intesa-xlsx", "2026-03-31", ["2026-03-01", "2026-03-31"], [{ entry: "a" }]);
  assert.deepEqual(collisions(merge(january, march)).map((o) => o.entry), ["a"]);

  const live = doc("live", "intesa-xlsx", "2026-02-01", ["2026-01-01", "2026-01-31"], [{ entry: "a" }, { entry: "b", amount: -100 }]);
  const quarterly = doc("quarterly", "intesa-pdf", "2026-04-01", ["2026-01-01", "2026-03-31"], [{ entry: "a" }, { entry: "c", amount: -100 }]);
  const blob = merge(live, quarterly);
  assert.deepEqual(collisions(blob), []);
  assert.deepEqual(coverageGaps(blob, 0).map((e) => e.entry).sort(), ["b", "c"]);
  blob.aliases.c = "b";
  assert.deepEqual(coverageGaps(blob, 0), []);
  assert.deepEqual(entries(blob).map((e) => [e.entry, e.formats]), [["a", ["intesa-pdf", "intesa-xlsx"]], ["b", ["intesa-pdf", "intesa-xlsx"]]]);
});

test("the Sources page pairs a movement two formats name differently, joins them on the edited ID, and clears orphaned edits", () => {
  const live = doc("live", "intesa-xlsx", "2026-02-01", ["2026-01-01", "2026-01-31"], [{ entry: "a" }, { entry: "b", amount: -100, dates: { value: "2026-01-15" } }]);
  const quarterly = doc("quarterly", "intesa-pdf", "2026-04-01", ["2026-01-01", "2026-03-31"], [{ entry: "a" }, { entry: "c", amount: -100, dates: { value: "2026-01-16" } }]);
  const ledger: Ledger = { ...emptyLedger(), sources: merge(live, quarterly), annotations: labels({
    c: { category: "expense:groceries", cadence: "once" }, gone: { category: "expense:groceries", cadence: "once" } }) };
  const { gaps, orphans } = sourceIssues(ledger);
  assert.deepEqual(gaps.map(({ entry, match, keep }) => [entry.entry, match?.entry, keep]), [["b", "c", "c"]]);
  assert.deepEqual(orphans, ["gone"]);
  const joined = removeOrphanedEdits(joinMovements(ledger, "c", "b"), orphans);
  assert.deepEqual(sourceIssues(joined), { collisions: [], gaps: [], balances: [], orphans: [] });
  assert.deepEqual(allTransactions(joined).map(({ id }) => id).sort(), ["a", "c"]);
  assert.deepEqual(Object.keys(joined.annotations!.transactions), ["c"]);
});

test("balances count a hold released on a later day, and a loop of joins still resolves", () => {
  const file = doc("live", "intesa-xlsx", "2026-02-01", ["2026-01-01", "2026-01-31"], [
    { entry: "hold", amount: -500, description: "Blocco conto per autorizzazione aperta", dates: { value: "2026-01-10" } },
    { entry: "release", amount: 500, description: "Storno di blocco conto generico", dates: { value: "2026-01-12" } },
  ]);
  file.balances[`${account}|2026-01-01`] = { amount: 1000, documents: ["live"] };
  const ledger: Ledger = { ...emptyLedger(), sources: file };
  assert.deepEqual(allTransactions(ledger), [], "holds are not spending");
  assert.deepEqual([balanceOn(ledger, account, "2026-01-11"), balanceOn(ledger, account, "2026-01-12")], [500, 1000]);
  const looped = { ...file, aliases: { hold: "release", release: "hold" } };
  assert.equal(entries(looped).length, 1);
});

test("ambiguous counterparts cannot be joined from either side", () => {
  const january: [string, string] = ["2026-01-01", "2026-01-31"];
  const live = doc("live", "intesa-xlsx", "2026-02-01", january, [{ entry: "a", dates: { value: "2026-01-15" } }]);
  const quarterly = doc("pdf", "intesa-pdf", "2026-04-01", january, [
    { entry: "b", dates: { value: "2026-01-15" } }, { entry: "c", dates: { value: "2026-01-16" } },
  ]);
  const ledger = { ...emptyLedger(), sources: merge(live, quarterly) };
  assert.equal(sourceIssues(ledger).gaps.length, 3);
  assert.ok(sourceIssues(ledger).gaps.every(({ match }) => !match));
  assert.throws(() => joinMovements(ledger, "a", "b"), /Review the match/);
});
