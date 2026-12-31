const test = require("node:test");
const assert = require("node:assert/strict");
const { createGoogle, MemoryStorage } = require("./fake_google.js");
const { MilkStore } = require("../frontend/store.js");

const URL_ = "https://script.google.com/macros/s/test/exec";
const net = google => async (url, o) => {
    if (google.offline) throw new TypeError("Failed to fetch");
    await new Promise(r => setImmediate(r));
    const text = google.post(o.body);
    if (google.loseReply) { google.loseReply = false; throw new TypeError("connection dropped"); }
    return new Response(text);
};

async function phone(google, email, o) {
    const s = new MilkStore({ storage: new MemoryStorage(), fetch: net(google), ...(o || {}) });
    await s.ready;
    google.offset += 60000;
    await s.requestCode(URL_, email);
    await s.login(URL_, email, google.lastCode(email));
    await s.sync();
    return s;
}
async function api(s, method, url, body, expected) {
    const res = await s.apiFetch(url, { method, body: body && JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, expected || 200, JSON.stringify(data));
    return data;
}
const milk = (id, o) => ({ person_id: id, person_type: "customer", milk_type: "cow", shift: "AM", date: "2026-12-10", litres: 2, fat: 0, ...o });
const view = s => [...s.records.values()].map(r => [r.k, r.d, r.x || 0, r.t, r.r]).sort((a, b) => a[0] < b[0] ? -1 : 1);

test("login: only allowed emails, right code, limited tries, single use", async () => {
    const g = createGoogle();
    const s = new MilkStore({ storage: new MemoryStorage(), fetch: net(g) });
    await s.ready;
    await assert.rejects(s.requestCode(URL_, "stranger@gmail.com"), { code: "not_allowed" });
    assert.equal(g.mails.length, 0);
    await s.requestCode(URL_, "son@gmail.com");
    await assert.rejects(s.requestCode(URL_, "son@gmail.com"), { code: "slow_down" });
    const code = g.lastCode("son@gmail.com");
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) await assert.rejects(s.login(URL_, "son@gmail.com", wrong), { code: "bad_code" });
    await assert.rejects(s.login(URL_, "son@gmail.com", code), { code: "bad_code" });
    g.offset += 60000;
    await s.requestCode(URL_, "son@gmail.com");
    const second = g.lastCode("son@gmail.com");
    g.offset += 11 * 60000;
    await assert.rejects(s.login(URL_, "son@gmail.com", second), { code: "bad_code" }, "expired");
    await s.requestCode(URL_, "son@gmail.com");
    await s.login(URL_, "son@gmail.com", g.lastCode("son@gmail.com"));
    await assert.rejects(s.login(URL_, "son@gmail.com", g.lastCode("son@gmail.com")), { code: "bad_code" }, "reused");
    assert.ok(!JSON.stringify(g.props).includes(s.meta.token), "token must not be stored in plain text");
    for (const token of [undefined, "", "guess", "__proto__"]) {
        assert.equal(JSON.parse(g.post(JSON.stringify({ action: "sync", token }))).code, "login");
    }
});

test("people: owner adds and removes, members cannot, removed phone is erased", async () => {
    const g = createGoogle();
    const owner = await phone(g, "owner@gmail.com");
    const son = await phone(g, "son@gmail.com");
    assert.equal(owner.meta.isOwner, true);
    assert.equal(son.meta.isOwner, false);
    await assert.rejects(son.admin("addMember", "x@gmail.com"), { code: "forbidden" });
    await assert.rejects(son.admin("listMembers"), { code: "forbidden" });
    await assert.rejects(owner.admin("removeMember", "owner@gmail.com"), { code: "forbidden" });
    await assert.rejects(owner.admin("addMember", "not an email"), { code: "bad_email" });
    await owner.admin("addMember", " New.Person@Gmail.com ");
    const added = await phone(g, "new.person@gmail.com");
    await api(owner, "POST", "/suppliers/", { id: 1, name: "Ravi" });
    await owner.sync();
    await added.sync();
    assert.equal(added.people("supplier").length, 1);
    await owner.admin("removeMember", "new.person@gmail.com");
    await assert.rejects(added.sync(), { code: "removed" });
    assert.equal(added.records.size, 0);
    assert.equal(added.storage.records.size, 0);
});

test("father sees what the son entered, including offline entries", async () => {
    const g = createGoogle();
    const father = await phone(g, "owner@gmail.com"), son = await phone(g, "son@gmail.com");
    await api(father, "POST", "/customers/", { id: 1, name: "Lakshmi" });
    await father.sync(); await son.sync();
    g.offline = true;
    await api(son, "POST", "/transactions/", milk(1));
    await assert.rejects(son.sync(), { code: "offline" });
    assert.equal(son.dirtyRecords().length, 1);
    g.offline = false;
    await son.sync(); await father.sync();
    assert.equal((await api(father, "GET", "/customers/"))[0].balance, 124);
    assert.deepEqual(view(father), view(son));
});

test("simultaneous entries and payments for one customer all count", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com"), b = await phone(g, "son@gmail.com");
    await api(a, "POST", "/customers/", { id: 1, name: "Lakshmi" });
    await a.sync(); await b.sync();
    await api(a, "POST", "/transactions/", milk(1));
    await api(b, "POST", "/transactions/", milk(1, { shift: "PM" }));
    await api(a, "POST", "/payments/", { customer_id: 1, amount: 100 });
    await api(b, "POST", "/payments/", { customer_id: 1, amount: 50 });
    await a.sync(); await b.sync(); await a.sync();
    for (const s of [a, b]) assert.equal(s.balances().get(1), 98);
});

test("same record changed on two phones: later edit kept, both are told", async () => {
    const g = createGoogle();
    let clock = Date.now();
    const a = await phone(g, "owner@gmail.com", { now: () => clock }), b = await phone(g, "son@gmail.com", { now: () => clock });
    await api(a, "POST", "/suppliers/", { id: 5, name: "Early" });
    clock += 1000;
    await api(b, "POST", "/suppliers/", { id: 5, name: "Late" });
    await b.sync(); await a.sync(); await b.sync(); // the later edit reaches Drive first
    for (const s of [a, b]) {
        assert.equal(s.people("supplier")[0].name, "Late");
        assert.equal(s.conflicts()[0].p.d.name, "Early");
        assert.equal(s.dirtyRecords().length, 0);
    }
    clock += 1000;
    await api(a, "PUT", "/rates/cow/customer", { rate: 70 });
    await a.sync(); await b.sync();
    clock -= 3600000; // this phone's clock is an hour slow, but it has seen the 70
    await api(b, "PUT", "/rates/cow/customer", { rate: 75 });
    await b.sync(); await a.sync();
    assert.equal(a.rate("cow", "customer"), 75);
    assert.equal(a.conflicts().length, 1);
});

test("re-using a deleted customer's ID starts from zero", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com"), b = await phone(g, "son@gmail.com");
    await api(a, "POST", "/customers/", { id: 1, name: "Old" });
    await api(a, "POST", "/transactions/", milk(1));
    await api(a, "DELETE", "/customers/1");
    await a.sync(); await b.sync();
    await api(b, "POST", "/customers/", { id: 1, name: "New" });
    await b.sync(); await a.sync();
    assert.equal(a.balances().get(1), 0);
});

test("lost replies and interrupted saves do not lose or double anything", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com"), b = await phone(g, "son@gmail.com");
    await api(a, "POST", "/customers/", { id: 1, name: "Lakshmi" });
    await api(a, "POST", "/payments/", { customer_id: 1, amount: 10 });
    g.loseReply = true;
    await assert.rejects(a.sync(), { code: "offline" });
    await a.sync(); await b.sync();
    assert.equal(b.balances().get(1), -10);
    assert.equal(a.conflicts().length, 0);
    await api(a, "POST", "/payments/", { customer_id: 1, amount: 5 });
    g.failNextProperty = "shard_"; // Drive file written, index not updated
    await assert.rejects(a.sync(), { code: "server" });
    await a.sync(); await b.sync();
    assert.equal(b.balances().get(1), -15);
});

test("a deleted Drive file is reported, not replaced by an empty one", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com");
    await api(a, "POST", "/suppliers/", { id: 1, name: "Ravi" });
    await a.sync();
    g.files = {};
    await api(a, "POST", "/suppliers/", { id: 2, name: "Sita" });
    await assert.rejects(a.sync(), { code: "server" });
    assert.equal(a.people("supplier").length, 2);
    assert.equal(a.dirtyRecords().length, 1);
});

test("server rejects damaged records", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com");
    const bad = [
        ["supplier|1", { name: "" }], ["supplier|0", { name: "x" }], ["txn|supplier|1|goat|2026-12-10|AM", { litres: 1, rate: 1, amount: 1 }],
        ["txn|supplier|1|cow|2026-12-10|AM", { litres: "1<b>", rate: 1, amount: 1 }], ["payment|abcdefgh", { customer_id: 1, amount: -5, date: "2026-12-10" }],
        ["__proto__", {}], ["rate|cow|supplier", { rate: 0 }]
    ];
    const res = await a.call({ action: "sync", token: a.meta.token, push: bad.map(([k, d]) => ({ k, d, t: 1 })) });
    assert.ok(res.results.length === bad.length && res.results.every(r => r.s === "bad"));
});

test("backup restores into an empty phone and never overwrites", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com");
    await api(a, "POST", "/customers/", { id: 1, name: "Lakshmi" });
    await api(a, "POST", "/transactions/", milk(1));
    const backup = a.exportBackup();
    const g2 = createGoogle();
    const c = await phone(g2, "owner@gmail.com");
    assert.equal(await c.importBackup(backup), 2);
    assert.equal(await c.importBackup(backup), 0);
    await c.sync();
    const d = await phone(g2, "son@gmail.com");
    assert.equal(d.balances().get(1), 124);
    await assert.rejects(c.importBackup("{}"));
});

test("several years of data reach a new phone", async () => {
    const g = createGoogle();
    const a = await phone(g, "owner@gmail.com");
    await api(a, "POST", "/customers/", { id: 1, name: "Lakshmi" });
    for (let y = 2024; y < 2027; y++) for (let m = 1; m <= 12; m++) for (let d = 1; d <= 28; d++) {
        await a.write(`txn|customer|1|cow|${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}|AM`, { litres: 1, fat: 0, amount: 60, rate: 60, g: 0, c: 1 });
    }
    await a.sync();
    const b = await phone(g, "son@gmail.com");
    assert.equal(b.balances().get(1), 3 * 12 * 28 * 60);
    assert.deepEqual(view(a), view(b));
});

test("random use of three phones with bad connections always ends up identical", async () => {
    for (let round = 0; round < 40; round++) {
        const g = createGoogle({ members: ["b@gmail.com", "c@gmail.com"] });
        const phones = [];
        for (const e of ["owner@gmail.com", "b@gmail.com", "c@gmail.com"]) phones.push(await phone(g, e));
        const pick = list => list[Math.floor(Math.random() * list.length)];
        const pending = [];
        let paid = 0;
        for (let i = 0; i < 80; i++) {
            const s = pick(phones), id = pick([1, 2, 3]);
            const send = (m, u, b) => s.apiFetch(u, { method: m, body: b && JSON.stringify(b) });
            g.loseReply = Math.random() < 0.1;
            await pick([
                () => send("POST", "/customers/", { id, name: pick(["A", "B", "C"]) }),
                () => Math.random() < 0.3 && send("DELETE", `/customers/${id}`),
                () => send("POST", "/transactions/", milk(id, { litres: pick([1, 2, 3]), shift: pick(["AM", "PM"]), date: pick(["2026-11-30", "2026-12-01"]) })),
                () => { const t = s.transactions("customer"); return t.length && send("DELETE", `/transactions/${encodeURIComponent(pick(t).id)}`); },
                async () => { const r = await send("POST", "/payments/", { customer_id: id, amount: 1 }); if (r.ok) paid++; },
                () => send("PUT", "/rates/cow/customer", { rate: pick([50, 60, 70]) }),
                () => { pending.push(s.sync().catch(() => {})); },
                () => s.sync().catch(() => {})
            ])();
        }
        await Promise.all(pending);
        g.loseReply = false;
        for (let i = 0; i < 2; i++) for (const s of phones) await s.sync();
        for (const s of phones) {
            assert.equal(s.dirtyRecords().length, 0);
            assert.deepEqual(view(s), view(phones[0]));
            assert.deepEqual(view({ records: s.storage.records }), view(s), "memory and disk agree");
            assert.equal([...s.ofType("payment")].length, paid, "no payment lost or doubled");
        }
    }
});

test("editing an entry: fixes a typo, moves shift, keeps the rate, reaches the other phone", async () => {
    const g = createGoogle();
    const one = await phone(g, "owner@gmail.com");
    const two = await phone(g, "son@gmail.com");
    await one.addPerson("supplier", { id: 1, name: "Ravi" });
    await one.addTransaction({ person_type: "supplier", person_id: 1, milk_type: "cow", shift: "AM", date: "2026-12-10", litres: 14, fat: 4 });
    await one.addTransaction({ person_type: "supplier", person_id: 1, milk_type: "cow", shift: "PM", date: "2026-12-10", litres: 2, fat: 4 });
    const [wrong, evening] = one.transactions("supplier");
    await one.updateRate("cow", "supplier", { rate: 70 });
    const next = { person_id: 1, milk_type: "cow", shift: "AM", date: "2026-12-10", litres: 1.4, fat: 4 };

    await assert.rejects(one.editEntry(wrong, { ...next, shift: "PM" }), /already has/);
    assert.equal((await one.editEntry(wrong, next, true)).rate, wrong.rate, "preview saves nothing");
    assert.equal(one.transactions("supplier")[0].litres, 14);
    await one.editEntry(wrong, next);
    assert.equal(one.transactions("supplier")[0].amount, 1.4 * 4 * wrong.rate / 10);
    await assert.rejects(one.editEntry(wrong, next), /changed or deleted/);

    await one.editEntry(evening, { ...next, shift: "PM", milk_type: "buffalo", litres: 2 });
    await one.sync();
    await two.sync();
    const seen = two.transactions("supplier").map(t => [t.shift, t.milk_type, t.litres]).sort();
    assert.deepEqual(seen, [["AM", "cow", 1.4], ["PM", "buffalo", 2]]);
});

