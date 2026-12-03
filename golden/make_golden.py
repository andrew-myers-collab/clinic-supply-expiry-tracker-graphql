"""Make the golden files from the original Python project.

Run from the repository root:
    python golden/make_golden.py ../clinic-supply-expiry-tracker

The original prints text only. This script calls its functions and its CLI
on synthetic data and writes the results as JSON in the shape of the GraphQL
port. The `lines` fields are the exact text that the original prints.
"""
import contextlib
import csv
import io
import json
import os
import sys
import tempfile
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else
                                   os.path.join(ROOT, "..", "clinic-supply-expiry-tracker")))

from clinicsupply import cli, db, demo, importer, reports  # noqa: E402
from clinicsupply.dates import DEFAULT_WINDOWS, days_left, is_expired, state  # noqa: E402
from clinicsupply.errors import CseError  # noqa: E402
from clinicsupply.fefo import plan_use, sort_fefo  # noqa: E402

PARSER = cli.build_parser()


def iso(d):
    return d.isoformat() if d else None


def call_cli(conn, today, argv):
    """Run one CLI command on conn. Return (exit code, lines) or raise CseError."""
    args = PARSER.parse_args(argv)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = cli.run(args, conn, today)
    return code, out.getvalue().splitlines()


def lot_row(lot, today):
    return {"lotId": lot.lot_id, "item": lot.name, "lotCode": lot.lot_code, "shelf": lot.shelf,
            "qty": lot.qty, "expiry": iso(lot.expiry),
            "daysLeft": days_left(lot.expiry, today) if lot.expiry else None, "cold": lot.cold}


def op_expiring(conn, today, args, only_expired=False):
    windows = tuple(sorted(set(args.get("windows", DEFAULT_WINDOWS))))
    argv = ["expired"] if only_expired else ["expiring", "--windows", ",".join(map(str, windows))]
    code, lines = call_cli(conn, today, argv)
    order = ["EXPIRED"] if only_expired else ["EXPIRED", "TODAY"] + [f"SOON{w}" for w in windows]
    rows = []
    lots = db.load_lots(conn)
    for key in order:
        group = [l for l in lots if l.qty > 0 and l.expiry is not None
                 and state(l.expiry, today, windows) == key]
        for lot in sorted(group, key=lambda l: (l.expiry, l.name, l.lot_code)):
            rows.append({"group": key, **lot_row(lot, today)})
    return {"rows": rows, "expiredCount": sum(r["group"] == "EXPIRED" for r in rows),
            "exitCode": code, "header": lines[0], "lines": lines[1:-1], "closing": lines[-1]}


def op_use_first(conn, today, args):
    shelf = args.get("shelf")
    code, lines = call_cli(conn, today, ["use-first"] + (["--shelf", shelf] if shelf is not None else []))
    rows = []
    for name, ls in reports._compare_sets(db.load_lots(conn), today).items():
        for i, lot in enumerate(ls):
            if shelf is not None and lot.shelf.casefold() != shelf.strip().casefold():
                continue
            soon = lot.expiry is not None and days_left(lot.expiry, today) <= 30
            rows.append((lot.shelf, name, i, {"mark": "USE_FIRST" if i == 0 else "LATER",
                                              "useSoon": soon, **lot_row(lot, today)}))
    rows.sort(key=lambda r: r[:3])
    return {"rows": [r[3] for r in rows], "header": lines[0], "lines": lines[1:]}


def op_summary(conn, today, args):
    sets = reports._compare_sets(db.load_lots(conn), today)
    items = [{"item": n, "lots": [{"lotId": l.lot_id, "lotCode": l.lot_code, "expiry": iso(l.expiry)}
                                  for l in sets[n]]} for n in sorted(sets)]
    return {"items": items, "lines": reports.use_first_summary(db.load_lots(conn), today)}


def op_stock(conn, today, args):
    code, lines = call_cli(conn, today, ["stock"])
    by_item = {}
    for lot in db.load_lots(conn, include_empty=True):
        by_item.setdefault(lot.name, []).append(lot)
    items = []
    for name in sorted(by_item):
        have = sort_fefo(by_item[name])
        items.append({"name": name, "unit": by_item[name][0].unit, "total": sum(l.qty for l in have),
                      "lotCount": len(have),
                      "lots": [{"lotId": l.lot_id, "lotCode": l.lot_code, "shelf": l.shelf,
                                "qty": l.qty, "expiry": iso(l.expiry), "cold": l.cold} for l in have]})
    moves, qty, bad = db.totals(conn)
    return {"items": items, "totalQty": qty, "moveTotal": moves, "mismatchedLots": bad,
            "consistent": moves == qty and bad == 0, "exitCode": code, "lines": lines}


def op_export(conn, today, args):
    with tempfile.TemporaryDirectory() as tmp:
        with open(importer.export_csv(conn, tmp), encoding="utf-8", newline="") as f:
            return f.read()


def op_add(conn, today, a):
    argv = ["add", a["item"], "--expiry", a["expiry"], "--qty", str(a["qty"])]
    for key, flag in (("lot", "--lot"), ("shelf", "--shelf"), ("unit", "--unit")):
        if key in a:
            argv += [flag, a[key]]
    argv += ["--cold"] if a.get("cold") else []
    argv += ["--confirm-far"] if a.get("confirmFar") else []
    before = len(db.load_lots(conn, include_empty=True))
    code, lines = call_cli(conn, today, argv)
    lot_id = int(lines[0].rsplit("Lot id ", 1)[1].rstrip("."))
    return {"lotId": lot_id, "merged": len(db.load_lots(conn, include_empty=True)) == before,
            "alreadyExpired": len(lines) > 1, "lines": lines}


def op_use(conn, today, a):
    item_id = None
    try:
        item_id = db.find_item(conn, a["item"])[0]
    except CseError:
        pass
    plan = plan_use(db.load_lots(conn, item_id), a["qty"], today) if item_id and a["qty"] > 0 else None
    code, lines = call_cli(conn, today, ["use", a["item"], "--qty", str(a["qty"])])
    return {"taken": [{"lotId": l.lot_id, "lotCode": l.lot_code, "qty": n, "expiry": iso(l.expiry),
                       "shelf": l.shelf} for l, n in plan.taken],
            "expiredSkipped": plan.expired_skipped, "usable": plan.usable, "short": plan.short,
            "exitCode": code, "lines": lines}


def op_discard(conn, today, a):
    lot = None
    try:
        lot = db.get_lot(conn, a["lotId"])
    except CseError:
        pass
    code, lines = call_cli(conn, today, ["discard", "--lot-id", str(a["lotId"]),
                                         "--reason", a.get("reason") or ""])
    reason = lines[0].rsplit("Reason: ", 1)[1][:-1]
    return {"lotId": lot.lot_id, "item": lot.name, "lotCode": lot.lot_code, "qty": lot.qty,
            "reason": reason, "lines": lines}


def op_import(conn, today, a):
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "in.csv")
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(a["csv"])
        argv = ["import", path] + (["--confirm-far"] if a.get("confirmFar") else [])
        code, lines = call_cli(conn, today, argv)
    errors = []
    for line in lines:
        if line.startswith("Line "):
            num, rest = line[5:].split(": ", 1)
            c, msg = rest.split(": ", 1)
            errors.append({"line": int(num), "code": c, "message": msg})
    loaded = int(lines[0].split()[1])
    return {"loaded": loaded, "skipped": len(errors), "errors": errors, "exitCode": code,
            "lines": lines}


OPS = {"expiring": op_expiring, "expired": lambda c, t, a: op_expiring(c, t, a, True),
       "useFirst": op_use_first, "useFirstSummary": op_summary, "stock": op_stock,
       "exportCsv": op_export, "addLot": op_add, "useStock": op_use, "discardLot": op_discard,
       "importCsv": op_import}


def demo_csv_and_seed():
    """Build the demo CSV text and the seed store with the two lots that have older received dates."""
    rows = []
    conn = db.connect(":memory:")
    for name, unit, shelf, cold, lots in demo.ITEMS:
        for code, expiry, qty in lots:
            if code in demo.RECEIVED:
                db.add_lot(conn, name, expiry, qty, demo.TODAY, lot=code, shelf=shelf, cold=cold,
                           unit=unit, received=demo.RECEIVED[code])
            else:
                rows.append([name, code, expiry, qty, shelf, "yes" if cold else "no", unit])
    rows.insert(len(rows) // 2, demo.BAD_ROW)
    buf = io.StringIO(newline="")
    w = csv.writer(buf)
    w.writerow(importer.COLUMNS)
    w.writerows(rows)
    return buf.getvalue(), dump_store(conn)


def dump_store(conn):
    items = [{"id": r[0], "name": r[1], "unit": r[2]}
             for r in conn.execute("SELECT item_id, name, unit FROM items ORDER BY item_id")]
    lots = [{"id": r[0], "itemId": r[1], "lotCode": r[2], "expiry": r[3], "received": r[4],
             "qty": r[5], "shelf": r[6], "cold": bool(r[7])}
            for r in conn.execute("SELECT lot_id, item_id, lot_code, expiry_date, received_date, "
                                  "qty, shelf, cold FROM lots ORDER BY lot_id")]
    moves = [{"id": r[0], "date": r[1][:10], "lotId": r[2], "delta": r[3], "kind": r[4],
              "reason": r[5]}
             for r in conn.execute("SELECT move_id, ts, lot_id, delta, kind, reason FROM moves "
                                   "ORDER BY move_id")]
    return {"items": items, "lots": lots, "moves": moves}


def load_seed(conn, seed):
    for i in seed["items"]:
        conn.execute("INSERT INTO items VALUES(?,?,?)", (i["id"], i["name"], i["unit"]))
    for l in seed["lots"]:
        conn.execute("INSERT INTO lots VALUES(?,?,?,?,?,?,?,?)",
                     (l["id"], l["itemId"], l["lotCode"], l["expiry"], l["received"], l["qty"],
                      l["shelf"], int(l["cold"])))
    for m in seed["moves"]:
        conn.execute("INSERT INTO moves VALUES(?,?,?,?,?,?)",
                     (m["id"], m["date"] + "T00:00:00", m["lotId"], m["delta"], m["kind"],
                      m["reason"]))
    conn.commit()


def run_case(name, today, seed, steps):
    conn = db.connect(":memory:")
    if seed:
        load_seed(conn, seed)
    t = date.fromisoformat(today)
    results = []
    for step in steps:
        op, args = step["op"], step.get("args", {})
        try:
            results.append({"op": op, "data": OPS[op](conn, t, args)})
        except CseError as e:
            results.append({"op": op, "error": {"code": e.code, "message": e.message,
                                                "exitCode": e.exit_code}})
    folder = os.path.join(HERE, name)
    os.makedirs(folder, exist_ok=True)
    write_json(os.path.join(folder, "input.json"),
               {"today": today, "seed": "data/demo-seed.json" if seed else None, "steps": steps})
    write_json(os.path.join(folder, "expected.json"), results)
    return conn


def write_json(path, obj):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.write("\n")


def lot_id_of(conn, code):
    return conn.execute("SELECT lot_id FROM lots WHERE lot_code = ?", (code,)).fetchone()[0]


def main():
    demo_csv, seed = demo_csv_and_seed()
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    with open(os.path.join(ROOT, "data", "demo_lots.csv"), "w", encoding="utf-8", newline="") as f:
        f.write(demo_csv)
    write_json(os.path.join(ROOT, "data", "demo-seed.json"), seed)
    imp = {"op": "importCsv", "args": {"csv": demo_csv}}

    # Case 1: the demo data and every report.
    run_case("demo", "2026-06-01", seed, [
        imp, {"op": "expiring"}, {"op": "expired"}, {"op": "useFirst"},
        {"op": "useFirst", "args": {"shelf": "B2"}}, {"op": "useFirstSummary"},
        {"op": "stock"}, {"op": "exportCsv"}])

    # Lot ids after the demo import, for the discard steps.
    probe = db.connect(":memory:")
    load_seed(probe, seed)
    call_cli(probe, demo.TODAY, ["import", os.path.join(ROOT, "data", "demo_lots.csv")])
    wd1, gm1, cb1 = (lot_id_of(probe, c) for c in ("WD1", "GM1", "CB1"))

    # Case 2: writes. FEFO use, shortage, discards, adds, and the errors.
    run_case("writes", "2026-06-01", seed, [
        imp,
        {"op": "useStock", "args": {"item": "gauze pads 4x4", "qty": 45}},
        {"op": "useStock", "args": {"item": "Saline flush", "qty": 31}},
        {"op": "useStock", "args": {"item": "Saline flush", "qty": 100}},
        {"op": "useStock", "args": {"item": "Alcohol  swabs", "qty": 10}},
        {"op": "useStock", "args": {"item": "No such item", "qty": 1}},
        {"op": "useStock", "args": {"item": "Face masks", "qty": 0}},
        {"op": "discardLot", "args": {"lotId": wd1}},
        {"op": "discardLot", "args": {"lotId": wd1}},
        {"op": "discardLot", "args": {"lotId": gm1}},
        {"op": "discardLot", "args": {"lotId": gm1, "reason": "  box torn  "}},
        {"op": "discardLot", "args": {"lotId": cb1, "reason": "water damage"}},
        {"op": "discardLot", "args": {"lotId": 999}},
        {"op": "addLot", "args": {"item": "Gauze pads 4x4", "expiry": "2027-02", "qty": 10,
                                  "lot": "G123", "shelf": "Z9"}},
        {"op": "addLot", "args": {"item": "Gauze pads 4x4", "expiry": "2027-02-28", "qty": 5,
                                  "lot": "G123"}},
        {"op": "addLot", "args": {"item": "  Ear  tips ", "expiry": "2026-05-31", "qty": 7,
                                  "lot": "ET1", "shelf": "C2", "cold": True, "unit": "bag"}},
        {"op": "addLot", "args": {"item": "ear TIPS", "expiry": "none", "qty": 3}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2026-02-30", "qty": 1}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2026-13", "qty": 1}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2027-01-01", "qty": 0}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2027-01-01", "qty": -4}},
        {"op": "addLot", "args": {"item": "   ", "expiry": "2027-01-01", "qty": 1}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2041-06-02", "qty": 1}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2041-06-01", "qty": 1}},
        {"op": "addLot", "args": {"item": "Ear tips", "expiry": "2050-01", "qty": 1,
                                  "confirmFar": True}},
        {"op": "stock"}, {"op": "expiring"}, {"op": "useFirst", "args": {"shelf": " c2 "}}])

    # Case 3: a later today, other windows, and shelf filters.
    run_case("later-today", "2026-09-01", seed, [
        imp, {"op": "expiring", "args": {"windows": [45, 14, 45]}}, {"op": "expired"},
        {"op": "expiring", "args": {"windows": [0]}},
        {"op": "useFirst", "args": {"shelf": "a1"}}, {"op": "useFirst", "args": {"shelf": "Z9"}},
        {"op": "useFirstSummary"}, {"op": "useStock", "args": {"item": "Exam gloves M", "qty": 9}}])

    # Case 4: CSV import rules on an empty store.
    run_case("import-rules", "2026-06-01", None, [
        {"op": "expiring"}, {"op": "expired"}, {"op": "useFirst"}, {"op": "stock"},
        {"op": "importCsv", "args": {"csv": "name,lot,expiry\nGauze,G1,2027-01-01\n"}},
        {"op": "importCsv", "args": {"csv": ""}},
        {"op": "importCsv", "args": {"csv":
            "﻿ Name ,LOT,Expiry,QTY,shelf,Cold,unit\r\n"
            "Gauze,G1,2027-01,10,B2,yes,box\r\n"
            "\r\n"
            ",,,,,,\r\n"
            "Gauze,G1,2027-01-31,5,A1,no,each\r\n"
            "\"Swabs, large\",S1,none,4,B1,Y,\r\n"
            "Swabs,S2,2026-02-29,4,B1,no,box\r\n"
            "Swabs,S3,2026-05-01,4,B1,maybe,box\r\n"
            "Swabs,S4,2026-05-01,x,B1,no,box\r\n"
            "Swabs,S5,2045-01-01,4,B1,no,box\r\n"
            "\"Note \"\"A\"\"\nline two\",N1,2026-05-01,2,B1,0,box\r\n"
            "Short row,R1\r\n"
            "Tape,T1,2026-07-15,3,B3,no,roll\n"}},
        {"op": "stock"}, {"op": "expiring", "args": {"windows": [60]}}, {"op": "exportCsv"}])

    # Case 5: leap day today and the 15-year limit.
    run_case("leap-day", "2028-02-29", None, [
        {"op": "addLot", "args": {"item": "Gauze", "expiry": "2043-02-28", "qty": 1}},
        {"op": "addLot", "args": {"item": "Gauze", "expiry": "2043-03-01", "qty": 1}},
        {"op": "addLot", "args": {"item": "Gauze", "expiry": "2028-02", "qty": 2, "lot": "L2"}},
        {"op": "addLot", "args": {"item": "Gauze", "expiry": "2028-02-28", "qty": 2, "lot": "L1"}},
        {"op": "addLot", "args": {"item": "Gauze", "expiry": "0000-01-01", "qty": 1}},
        {"op": "useStock", "args": {"item": "gauze", "qty": 3}},
        {"op": "stock"}, {"op": "useFirst"}, {"op": "expiring"}])

    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        demo.run_demo()
    with open(os.path.join(HERE, "demo", "demo.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(out.getvalue())
    print("Golden files written.")


if __name__ == "__main__":
    main()
