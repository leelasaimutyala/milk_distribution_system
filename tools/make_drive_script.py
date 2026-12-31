"""Fill the owner and starting members into the Drive script.

Reads drive-backend/people.json (not committed, it holds personal addresses):
    {"owner": "owner@gmail.com", "members": ["someone@gmail.com"]}
Writes drive-backend/PASTE_INTO_GOOGLE.gs, ready to paste into script.google.com.
"""
import json
from pathlib import Path

folder = Path(__file__).resolve().parent.parent / "drive-backend"
people = json.loads((folder / "people.json").read_text(encoding="utf-8"))
owner = people["owner"].strip().lower()
members = [m.strip().lower() for m in people["members"]]

code = (folder / "Code.gs").read_text(encoding="utf-8")
for old, new in (
    ("'__OWNER_EMAIL__'", json.dumps(owner)),
    ("['__INITIAL_MEMBERS__']", json.dumps(members)),
):
    if code.count(old) != 1:
        raise SystemExit(f"Expected exactly one {old} in Code.gs")
    code = code.replace(old, new)

out = folder / "PASTE_INTO_GOOGLE.gs"
out.write_text(code, encoding="utf-8")
print(f"Wrote {out}")
