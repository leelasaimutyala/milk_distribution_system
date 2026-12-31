// Turns a sheet (from xlsx.js) into a list of changes to make. Nothing is saved here:
// the screen shows the plan first, and store.applyImport() saves it.
(function (root) {
    "use strict";

    const ID = /^[1-9]\d{0,11}$/;
    const value = (row, col) => row && row.get(col) ? row.get(col).value : null;
    const text = v => v === null || v === undefined ? "" : String(v).trim();
    const number = v => {
        const n = typeof v === "number" ? v : Number(text(v) || NaN);
        return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
    };
    const sorted = rows => [...rows.keys()].sort((a, b) => a - b);
    const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

    // A list of suppliers or customers: columns headed "ID" and "Name".
    function planPeople(rows, type, existing) {
        let head = 0, idCol = 0, nameCol = 0;
        for (const r of sorted(rows).slice(0, 10)) {
            for (const [col, cell] of rows.get(r)) {
                const title = text(cell.value).toLowerCase();
                if (/^((supplier|customer)\s*)?id$/.test(title)) idCol = col;
                if (/^((supplier|customer)\s*)?name$/.test(title)) nameCol = col;
            }
            if (idCol && nameCol) { head = r; break; }
        }
        if (!head) throw new Error('The sheet needs a heading row with "ID" and "Name"');

        const names = new Map(existing.map(p => [p.id, p.name]));
        const plan = { add: [], rename: [], same: 0, problems: [] };
        const seen = new Set();
        for (const r of sorted(rows).filter(r => r > head)) {
            const id = text(value(rows.get(r), idCol));
            const name = text(value(rows.get(r), nameCol));
            if (!id && !name) continue;
            if (!ID.test(id)) plan.problems.push(`Row ${r}: "${id}" is not a whole number above 0`);
            else if (!name || name.length > 100) plan.problems.push(`Row ${r}: ID ${id} has no usable name`);
            else if (seen.has(Number(id))) plan.problems.push(`Row ${r}: ID ${id} appears twice, only the first is used`);
            else {
                seen.add(Number(id));
                if (!names.has(Number(id))) plan.add.push({ type, id: Number(id), name });
                else if (names.get(Number(id)) !== name) plan.rename.push({ type, id: Number(id), name, old: names.get(Number(id)) });
                else plan.same++;
            }
        }
        return plan;
    }

    // The day of the month, from an Excel date number or a date typed as text.
    function dayOfMonth(v) {
        if (typeof v === "number") {
            if (v >= 1 && v <= 31) return Math.floor(v);
            return v > 20000 && v < 80000 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).getUTCDate() : 0;
        }
        const iso = text(v).match(/^\d{4}-\d{1,2}-(\d{1,2})/) || text(v).match(/^(\d{1,2})[-/.]\d{1,2}[-/.]\d{2,4}$/);
        return iso ? Number(iso[1]) : 0;
    }

    // The monthly milk sheet: a row of supplier IDs, under it "Litre", "Fat" for each,
    // then two rows for every date (morning, then evening). Blocks of IDs to the right
    // of the "Dairy" columns are a second set, so a supplier can appear in both.
    function readMilkSheet(rows) {
        const sheet = { entries: [], dairy: [], ids: [[], []], rates: [0, 0], problems: [] };
        const order = sorted(rows);
        let columns = null;
        for (let i = 0; i < order.length; i++) {
            const r = order[i], row = rows.get(r), first = text(value(row, 1)).toUpperCase();
            if (first === "DATE") {
                const sub = rows.get(r + 1) || new Map();
                const is = (col, word) => text(value(sub, col)).toLowerCase() === word;
                columns = { people: [], dairy: 0 };
                let block = 0;
                for (const col of [...row.keys()].sort((a, b) => a - b)) {
                    const title = text(value(row, col));
                    if (title.toLowerCase() === "dairy") {
                        columns.dairy = col;
                        block = 1;
                    } else if (ID.test(title) && is(col, "litre") && is(col + 1, "fat")) {
                        columns.people.push({ id: Number(title), col, block });
                        if (!sheet.ids[block].includes(Number(title))) sheet.ids[block].push(Number(title));
                    }
                }
                continue;
            }
            if (!columns) continue;
            if (/^(MORNING|EVENING|TOTAL|SUBTOTAL)/.test(first)) { columns = null; continue; }

            // The sheet's own rate, taken from a formula such as (C3*(D3*10*82)/100).
            for (const p of columns.people) {
                const cell = row.get(p.col + 2);
                const rate = cell && cell.formula.match(/\*\s*10\s*\*\s*(\d+(?:\.\d+)?)/);
                if (rate && !sheet.rates[p.block]) sheet.rates[p.block] = Number(rate[1]);
            }

            const day = dayOfMonth(value(row, 1));
            if (!day) continue;
            [["AM", r], ["PM", r + 1]].forEach(([shift, at]) => {
                const line = rows.get(at);
                if (!line || (shift === "PM" && dayOfMonth(value(line, 1)))) return;
                for (const p of columns.people) {
                    const litres = number(value(line, p.col)), fat = number(value(line, p.col + 1));
                    if (!litres && !fat) continue;
                    if (litres > 0 && fat > 0) sheet.entries.push({ day, shift, id: p.id, block: p.block, litres, fat });
                    else sheet.problems.push(`Day ${day} ${shift}, ID ${p.id}: needs both litres and fat`);
                }
                if (columns.dairy) {
                    const [litres, fat, snf, amount] = [0, 1, 2, 3].map(n => number(value(line, columns.dairy + n)));
                    if (!litres && !fat && !snf && !amount) return;
                    if (litres > 0 && fat > 0 && snf > 0 && amount > 0) sheet.dairy.push({ day, shift, litres, fat, snf, amount });
                    else sheet.problems.push(`Day ${day} ${shift}: dairy needs litres, fat, SNF and amount`);
                }
            });
        }
        if (!sheet.ids[0].length && !sheet.ids[1].length) {
            throw new Error('This does not look like the milk sheet: no "DATE" row with supplier IDs over "Litre" and "Fat"');
        }
        return sheet;
    }

    // options: { month: "2026-12", today, milk: [type, type], rate: [n, n] }
    // has(key) tells whether the app already holds that entry.
    function planMilk(sheet, options, suppliers, has) {
        const [year, month] = options.month.split("-").map(Number);
        const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
        const date = day => `${options.month}-${String(day).padStart(2, "0")}`;
        const known = new Set(suppliers.map(s => s.id));
        const plan = { add: [], entries: [], dairy: [], skipped: 0, problems: sheet.problems.slice() };
        const used = new Set();
        const dateOk = e => {
            if (e.day <= last && date(e.day) <= options.today) return true;
            plan.problems.push(`Day ${e.day} ${e.shift}: that date is ${e.day > last ? "not in the chosen month" : "in the future"}`);
            return false;
        };
        for (const e of sheet.entries.filter(dateOk)) {
            const milk = options.milk[e.block], rate = options.rate[e.block];
            if (!(rate > 0)) throw new Error("Enter the rate for every block of suppliers");
            const key = `txn|supplier|${e.id}|${milk}|${date(e.day)}|${e.shift}`;
            if (used.has(key)) {
                plan.problems.push(`Day ${e.day} ${e.shift}, ID ${e.id}: two ${milk} entries, only the first is used`);
            } else if (has(key)) {
                plan.skipped++;
            } else {
                plan.entries.push({ key, id: e.id, litres: e.litres, fat: e.fat, rate, amount: e.litres * e.fat * rate / 10 });
                if (!known.has(e.id)) {
                    known.add(e.id);
                    plan.add.push({ type: "supplier", id: e.id, name: `Supplier ${e.id}` });
                }
            }
            used.add(key);
        }
        for (const e of sheet.dairy.filter(dateOk)) {
            const key = `dairy|${date(e.day)}|${e.shift}`;
            if (has(key) || used.has(key)) plan.skipped++;
            else plan.dairy.push({ key, litres: e.litres, fat: e.fat, snf: e.snf, amount: e.amount });
            used.add(key);
        }
        const all = plan.entries.concat(plan.dairy);
        plan.litres = round2(plan.entries.reduce((n, e) => n + e.litres, 0));
        plan.amount = round2(plan.entries.reduce((n, e) => n + e.amount, 0));
        plan.count = all.length;
        return plan;
    }

    const api = { planPeople, readMilkSheet, planMilk, dayOfMonth };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Importer = api;
})(globalThis);
