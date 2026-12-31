// Same random day-to-day use on the original FastAPI backend and on the phone's
// store: every answer and report must match. Needs OLD_API=http://127.0.0.1:8123
const test = require("node:test");
const assert = require("node:assert/strict");
const { MemoryStorage } = require("./fake_google.js");
const { MilkStore } = require("../frontend/store.js");

function same(a, b, where) {
    if (typeof a === "number" && typeof b === "number") return assert.ok(Math.abs(a - b) < 0.006, `${where}: ${a} != ${b}`);
    if (a && b && typeof a === "object") {
        assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), where);
        return Object.keys(a).forEach(k => same(a[k], b[k], `${where}.${k}`));
    }
    assert.equal(a, b, where);
}
const sortAll = r => {
    const key = x => JSON.stringify([x.date, x.shift, x.supplier_id, x.customer_id, x.id, x.litres, x.fat, x.name]);
    for (const k of Object.keys(r)) if (Array.isArray(r[k])) r[k].sort((a, b) => key(a) < key(b) ? -1 : 1);
    return r;
};

test("matches the original backend", { skip: !process.env.OLD_API }, async () => {
    const store = new MilkStore({ storage: new MemoryStorage() });
    const pick = l => l[Math.floor(Math.random() * l.length)];
    const ids = new Map();
    const both = async (method, url, body, newUrl) => {
        const o = { method, body: body && JSON.stringify(body), headers: { "Content-Type": "application/json" } };
        const [x, y] = [await fetch(process.env.OLD_API + url, o), await store.apiFetch(newUrl || url, o)];
        assert.equal(y.status, x.status, `${method} ${url} ${JSON.stringify(body)}`);
        return [await x.json(), await y.json()];
    };
    for (let i = 1; i <= 6; i++) {
        await both("POST", "/suppliers/", { id: i, name: "S" + i });
        await both("POST", "/customers/", { id: i, name: "C" + i });
    }
    let saved = 0;
    for (let i = 0; i < 400; i++) {
        const type = pick(["supplier", "customer"]);
        const date = `2026-12-${String(1 + Math.floor(Math.random() * 14)).padStart(2, "0")}`;
        const body = {
            person_id: pick([1, 2, 3, 4, 5, 6, 99]), person_type: type, milk_type: pick(["cow", "buffalo"]), shift: pick(["AM", "PM"]),
            date, litres: Math.round(Math.random() * 200) / 10 + 0.5, fat: type === "customer" ? 0 : Math.round(Math.random() * 80) / 10
        };
        const [a, b] = await both("POST", "/transactions/", body);
        if (a.id) { saved++; ids.set(b.id, a.id); same(a.amount, b.amount, "amount"); same(a.rate, b.rate, "rate"); }
        else assert.equal(a.detail, b.detail);
        if (i % 9 === 0) await both("POST", "/payments/", { customer_id: pick([1, 2, 3, 99]), amount: pick([10, 99.5]) });
        if (i % 25 === 0) await both("PUT", `/rates/${pick(["cow", "buffalo"])}/${type}`, { rate: pick([58, 61.5, 70]) });
        if (i % 10 === 0) {
            const t = pick([...ids.keys()]);
            if (t) { await both("DELETE", `/transactions/${ids.get(t)}`, null, `/transactions/${encodeURIComponent(t)}`); ids.delete(t); }
        }
    }
    for (let d = 1; d <= 9; d++) await both("POST", "/dairy/", { date: `2026-12-0${d}`, shift: pick(["AM", "PM"]), litres: 50, fat: 4.2, snf: 8.5, amount: 2000 + d });
    await both("DELETE", "/suppliers/6");
    assert.ok(saved > 100);
    same(...await both("GET", "/customers/"), "customers");
    for (const [s, e] of [["2026-12-01", "2026-12-14"], ["2026-12-05", "2026-12-06"], ["2025-01-01", "2025-01-02"]]) {
        const [a, b] = await both("GET", `/reports/fortnight?start=${s}&end=${e}`);
        b.balances.forEach(x => delete x.id); // new field: matches balances by ID, not name
        same(sortAll(a), sortAll(b), "report");
    }
    console.log(`compared ${saved} saved entries`);
});
