"""Copy data from the old FastAPI server into a backup file the app can import.

    python tools/export_from_old_server.py https://your-backend.onrender.com

Only reads from the server. Writes milk_backup_from_server.json, which you restore in
the app under Sync & Users > "Restore missing records from a file".

The old server has no endpoint that lists payments, so past payments are folded into
each customer's opening balance. Current balances come out the same.
"""
import json
import sys
import urllib.request


def get(base, path):
    with urllib.request.urlopen(f"{base}{path}", timeout=120) as response:
        return json.load(response)


def convert(suppliers, customers, transactions, rates, dairy):
    records = [{"k": f"supplier|{s['id']}", "d": {"name": s["name"]}} for s in suppliers]
    bought = {}
    for t in transactions:
        if t["person_type"] == "customer":
            bought[t["person_id"]] = bought.get(t["person_id"], 0) + t["amount"]
        key = f"txn|{t['person_type']}|{t['person_id']}|{t['milk_type']}|{t['date']}|{t['shift']}"
        records.append({"k": key, "d": {
            "litres": t["litres"], "fat": t["fat"] or 0, "amount": t["amount"],
            "rate": t["rate"] or 82.0, "g": 0, "c": t["id"],
        }})
    for c in customers:
        opening = round((c["balance"] or 0) - bought.get(c["id"], 0), 2)
        records.append({"k": f"customer|{c['id']}", "d": {"name": c["name"], "g": 0, "opening": opening}})
    records += [{"k": f"rate|{r['milk_type']}|{r['person_type']}", "d": {"rate": r["rate"]}} for r in rates]
    records += [{"k": f"dairy|{d['date']}|{d['shift']}", "d": {
        "litres": d["litres"], "fat": d["fat"], "snf": d["snf"], "amount": d["amount"]}} for d in dairy]
    return {"app": "milk-distribution", "version": 1, "records": records}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    url = sys.argv[1].rstrip("/")
    backup = convert(*(get(url, p) for p in ("/suppliers/", "/customers/", "/transactions/", "/rates/", "/dairy/")))
    keys = [r["k"] for r in backup["records"]]
    if len(keys) != len(set(keys)):
        print("Warning: the server has duplicate entries; only the first of each will be imported.")
    with open("milk_backup_from_server.json", "w", encoding="utf-8") as f:
        json.dump(backup, f)
    print(f"Saved {len(keys)} records to milk_backup_from_server.json")
