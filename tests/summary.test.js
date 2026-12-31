const test = require("node:test");
const assert = require("node:assert/strict");
const Summary = require("../frontend/summary.js");
const { createGoogle, MemoryStorage } = require("./fake_google.js");
const { MilkStore } = require("../frontend/store.js");

const range = (kind, offset, today) => Object.values(Summary.periodRange(kind, offset, today)).join(" ");

test("fortnights are 1-15 and 16 to month end, never past today", () => {
    assert.equal(range("fortnight", 0, "2026-12-12"), "2026-12-01 2026-12-12");
    assert.equal(range("fortnight", 0, "2026-12-15"), "2026-12-01 2026-12-15");
    assert.equal(range("fortnight", 0, "2026-12-16"), "2026-12-16 2026-12-16");
    assert.equal(range("fortnight", -1, "2026-12-12"), "2026-11-16 2026-11-30");
    assert.equal(range("fortnight", -1, "2027-01-03"), "2026-12-16 2026-12-31");
    assert.equal(range("fortnight", -1, "2028-03-20"), "2028-03-01 2028-03-15");
    assert.equal(range("fortnight", -2, "2028-03-20"), "2028-02-16 2028-02-29");
    assert.equal(range("month", 0, "2026-12-12"), "2026-12-01 2026-12-12");
    assert.equal(range("month", -1, "2027-01-05"), "2026-12-01 2026-12-31");
    assert.equal(range("day", -1, "2027-01-01"), "2026-12-31 2026-12-31");
});

const entry = (person_id, litres, date, shift, o) => ({ person_id, litres, date, shift, milk_type: "cow", amount: 0, created: 0, ...o });
const ten = Array.from({ length: 10 }, (_, i) => entry(i + 1, 4, "2026-12-10", "AM"));
const check = (sold, dairy) => Summary.dailyCheck({
    supplier: ten, customer: [entry(1, sold, "2026-12-10", "AM")], cash: [], dairy: dairy ? [entry(undefined, dairy, "2026-12-10", "AM")] : []
}, "2026-12-10", "AM");

test("daily check: about one sample per supplier entry is expected", () => {
    assert.equal(check(20, 21).status, "ok");
    assert.equal(check(20, 20.5).status, "ok");
    assert.equal(check(20, 23).status, "high");
    assert.equal(check(20, 19).status, "low");
    assert.equal(check(20, 0).status, "waiting");
    assert.equal(check(20, 21).margin, 1);
});

test("missing suppliers and unusual litres", () => {
    const past = ["2026-12-07", "2026-12-08", "2026-12-09"].flatMap(d => [entry(1, 1.3, d, "AM"), entry(2, 2, d, "AM")]);
    const list = [...past, entry(1, 1.3, "2026-12-10", "AM")];
    const people = [{ id: 1 }, { id: 2 }, { id: 3 }];
    assert.deepEqual(Summary.missingSuppliers(list, people, "2026-12-10", "AM"), [{ id: 2 }]);
    assert.deepEqual(Summary.missingSuppliers(list, people, "2026-12-10", "PM"), []);
    const usual = Summary.usualLitres(list, 1, "cow");
    assert.ok(Summary.isUnusual(13, usual));
    assert.ok(!Summary.isUnusual(1.5, usual));
    assert.ok(!Summary.isUnusual(13, Summary.usualLitres(list, 3, "cow")), "no history, no warning");
});

test("cash sales: many per session, synced, counted, no balance, deletable", async () => {
    const g = createGoogle();
    const url = "https://script.google.com/macros/s/test/exec";
    const phone = async email => {
        const s = new MilkStore({ storage: new MemoryStorage(), fetch: async (u, o) => new Response(g.post(o.body)) });
        await s.ready;
        g.offset += 60000;
        await s.requestCode(url, email);
        await s.login(url, email, g.lastCode(email));
        return s;
    };
    const post = async (s, u, body) => (await s.apiFetch(u, { method: "POST", body: JSON.stringify(body) })).json();
    const one = await phone("owner@gmail.com");
    const two = await phone("son@gmail.com");
    await post(one, "/customers/", { id: 1, name: "Asha" });
    const sale = { date: "2026-12-10", shift: "AM", milk_type: "buffalo", litres: 0.5 };
    const first = await post(one, "/cash/", sale);
    await post(one, "/cash/", sale);
    assert.equal(first.amount, 0.5 * one.rate("buffalo", "customer"));
    await one.sync();
    await two.sync();
    assert.equal(two.cashSales().length, 2);
    assert.equal(two.people("customer")[0].balance, 0);
    assert.equal(two.report("2026-12-01", "2026-12-15").cash.length, 2);

    await two.apiFetch(`/transactions/${encodeURIComponent(first.id)}`, { method: "DELETE" });
    await two.sync();
    await one.sync();
    assert.equal(one.cashSales().length, 1);

    const copy = new MilkStore({ storage: new MemoryStorage() });
    await copy.ready;
    await copy.importBackup(one.exportBackup());
    assert.equal(copy.cashSales().length, 1);
});

test("one person's cow and buffalo milk, each split into AM and PM", () => {
    const e = (milk_type, shift, litres, fat, rate, amount) => ({ milk_type, shift, litres, fat, rate, amount });
    const [cow, buffalo] = Summary.byMilk([
        e("buffalo", "PM", 5, 6, 60, 180), e("cow", "AM", 2, 4, 62, 50), e("cow", "AM", 6, 5, 64, 192), e("cow", "PM", 1, 4, 62, 25)
    ]);
    assert.deepEqual([cow.milk, cow.AM.litres, cow.AM.amount, cow.AM.low, cow.AM.high], ["cow", 8, 242, 62, 64]);
    assert.equal(cow.AM.fat, 4.75);
    assert.equal(cow.PM.litres, 1);
    assert.equal(cow.all.amount, 267);
    assert.deepEqual([buffalo.AM.count, buffalo.PM.litres], [0, 5]);
});

