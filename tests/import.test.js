const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Xlsx = require("../frontend/xlsx.js");
const Importer = require("../frontend/importer.js");
const { MemoryStorage, createGoogle } = require("./fake_google.js");
const { MilkStore } = require("../frontend/store.js");

const file = name => path.join(__dirname, "..", name);
const read = name => Xlsx.readSheet(fs.readFileSync(file(name)));
const sheet = lines => new Map(lines.map((cells, i) => [i + 1,
    new Map(cells.map((v, c) => [c + 1, { value: v, formula: "" }]).filter(([, cell]) => cell.value !== null))]));

test("the sample files can be read", async () => {
    for (const type of ["supplier", "customer"]) {
        const plan = Importer.planPeople(await read(`templates/${type}s_sample.xlsx`), type, []);
        assert.equal(plan.add.length, 3);
        assert.deepEqual(plan.problems, []);
    }
});

test("people: new, renamed, unchanged and bad rows", () => {
    const rows = sheet([["ID", "Name"], [1, "Asha"], [2, "Ravi"], [3, "Same"], [1, "Twice"], ["x", "Bad"], [4, null]]);
    const plan = Importer.planPeople(rows, "supplier", [{ id: 2, name: "Old" }, { id: 3, name: "Same" }]);
    assert.deepEqual(plan.add.map(p => p.id), [1]);
    assert.deepEqual(plan.rename.map(p => [p.old, p.name]), [["Old", "Ravi"]]);
    assert.equal(plan.same, 1);
    assert.equal(plan.problems.length, 3);
    assert.throws(() => Importer.planPeople(sheet([["Number", "Who"]]), "supplier", []), /ID/);
});

const milk = () => sheet([
    ["DATE", null, 1, null, null, 5, null, null, "Dairy", null, null, null, 5, null, null],
    [null, null, "Litre", "Fat", "Rate", "Litre", "Fat", "Rate", "Litre", "Fat", "Snf", "Rate", "Litre", "Fat", "Rate"],
    [46023, null, 2, 6, null, 1.3, 5, null, 10, 6, 8.5, 500, 3, 4, null],
    [null, null, 2.5, 6.5, null, null, null, null, null, null, null, null, 1, null, null],
    ["Morning", null, 99, 99]
]);
const options = { month: "2026-12", today: "2026-12-12", milk: ["buffalo", "cow"], rate: [82, 82] };

test("milk sheet: two rows per date, both blocks, totals row ignored", () => {
    const found = Importer.readMilkSheet(milk());
    assert.deepEqual(found.ids, [[1, 5], [5]]);
    assert.equal(found.entries.length, 4);
    assert.equal(found.dairy.length, 1);
    assert.equal(found.problems.length, 1); // litres without fat
    const plan = Importer.planMilk(found, options, [{ id: 1 }], () => false);
    assert.equal(plan.entries[0].key, "txn|supplier|1|buffalo|2026-12-01|AM");
    assert.equal(plan.entries[0].amount, 2 * 6 * 82 / 10);
    assert.deepEqual(plan.add.map(p => p.name), ["Supplier 5"]);
    assert.equal(Importer.planMilk(found, { ...options, month: "2027-01" }, [], () => false).count, 0, "future month");
});

test("the attached December sheet is recognised (it has no litres yet)", { skip: !fs.existsSync(file("December.xlsx")) }, async () => {
    const found = Importer.readMilkSheet(await read("December.xlsx"));
    assert.equal(found.ids[0].length, 33);
    assert.deepEqual(found.ids[1], [5, 37, 59, 82]);
    assert.deepEqual(found.rates, [82, 0]); // no formulas right of Dairy
    assert.equal(found.entries.length + found.dairy.length, 0);
});

test("import syncs to another phone, never overwrites, and can be undone", async () => {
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
    const one = await phone("owner@gmail.com");
    const two = await phone("son@gmail.com");
    await one.addPerson("supplier", { id: 1, name: "Ravi" });
    const found = Importer.readMilkSheet(milk());
    const plan = Importer.planMilk(found, options, one.people("supplier"), k => !!one.live(k));
    assert.equal(await one.applyImport({ people: plan.add, entries: plan.entries, dairy: plan.dairy }), 6);
    await one.sync();
    await two.sync();
    assert.equal(two.transactions("supplier").length, 4);
    assert.equal(two.dairyEntries().length, 1);
    assert.equal(Importer.planMilk(found, options, two.people("supplier"), k => !!two.live(k)).count, 0, "nothing twice");

    assert.equal(await one.undoImport(), 6);
    await one.sync();
    await two.sync();
    assert.equal(two.transactions("supplier").length, 0);
    assert.deepEqual(two.people("supplier").map(p => p.name), ["Ravi"]);
});
