// Home dashboard (summary, then one group, then one person) and the daily check.
const GROUPS = {
    supplier: { label: "Suppliers", icon: "supplier" },
    customer: { label: "Customers", icon: "customer" },
    dairy: { label: "Dairy", icon: "dairy" }
};
const dash = {
    kind: "day", offset: 0, custom: { start: "", end: "" },
    group: null, person: null, shift: "all", milk: "all", search: ""
};
let checkShift = null;

const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const nowShift = () => new Date().getHours() < 12 ? "AM" : "PM";
const num = (n, digits = 2) => (Number(n) || 0).toFixed(digits);
const litresText = n => `${num(Math.abs(n) < 0.005 ? 0 : n)} L`;
const milkName = m => m === "cow" ? "Cow" : "Buffalo";
const personTitle = g => `${g.id === "cash" ? "" : `${g.id} &middot; `}${escapeHtml(g.name)}`;

function dashData() {
    return {
        supplier: store.transactions("supplier"),
        customer: store.transactions("customer"),
        cash: store.cashSales(),
        dairy: store.dairyEntries()
    };
}

function dashRange() {
    if (dash.kind !== "custom") return Summary.periodRange(dash.kind, dash.offset, localDay());
    const { start, end } = dash.custom;
    return start <= end ? { start, end } : { start: end, end: start };
}

function rangeTitle(r) {
    if (r.start !== r.end) return `${Summary.dayLabel(r.start)} to ${Summary.dayLabel(r.end)} ${r.end.slice(0, 4)}`;
    return `${r.start === localDay() ? "Today, " : ""}${Summary.dayLabel(r.start)} ${r.start.slice(0, 4)}`;
}

// The cow / buffalo choice. Dairy entries have no milk type.
function byChosenMilk(list) {
    return dash.milk === "all" ? list : list.filter(e => e.milk_type === dash.milk);
}

const byChosenShift = list => dash.shift === "all" ? list : list.filter(e => e.shift === dash.shift);

function listOf(data, type) {
    if (type === "dairy") return data.dairy;
    return byChosenMilk(type === "customer" ? data.customer.concat(data.cash) : data.supplier);
}

// Entries of the open group, in the chosen dates, milk and shift.
function groupEntries(data, r) {
    return byChosenShift(Summary.within(listOf(data, dash.group), r.start, r.end));
}

function dashFilters() {
    const shift = dash.group ? filterBar("shift", dash.shift, [["all", "AM + PM"], ["AM", "AM"], ["PM", "PM"]]) : "";
    const milk = dash.group === "dairy" ? "" : filterBar("milk", dash.milk, MILK_OPTIONS);
    return shift + milk;
}

function entryRow(e, withDate) {
    const chip = `<span class="chip ${e.shift.toLowerCase()}">${e.shift}</span>`;
    const head = `${withDate ? `<strong>${Summary.dayLabel(e.date)}</strong> ` : ""}${chip}`;
    const parts = dash.group === "dairy"
        ? [litresText(e.litres), `Fat ${num(e.fat, 1)}`, `SNF ${num(e.snf, 1)}`]
        : [milkName(e.milk_type), litresText(e.litres),
            ...(dash.group === "supplier" ? [`Fat ${num(e.fat, 1)}`] : []), `Rate ${e.rate}`];
    return `<div class="line">${head} ${parts.map(p => `<span>${p}</span>`).join(" ")} <b>${formatMoney(e.amount)}</b></div>`;
}

function mainTable(data, r) {
    const o = Summary.overview({
        supplier: byChosenMilk(data.supplier), customer: byChosenMilk(data.customer),
        cash: byChosenMilk(data.cash), dairy: data.dairy
    }, r.start, r.end);
    const cell = t => `<div>${num(t.litres)}<span class="unit"> L</span></div><small>${formatMoney(t.amount)}</small>`;
    return `<div class="summary-grid">
        <div class="grid-row grid-head"><span>AM</span><span>PM</span><span>Total</span></div>
        ${Object.entries(GROUPS).filter(([key]) => dash.milk === "all" || key !== "dairy").map(([key, g]) => `
        <button class="grid-row ${key}" data-group="${key}">
            <span class="grid-name">${icon(g.icon)} ${g.label} <span class="arrow">&rsaquo;</span></span>
            <span>${cell(o[key].AM)}</span><span>${cell(o[key].PM)}</span><span class="grid-total">${cell(o[key].all)}</span>
        </button>`).join("")}
    </div>
    <p class="hint">${dash.milk === "all" ? "" : "Dairy milk is not separated into cow and buffalo. "}Tap a row to see the details.</p>`;
}

const totalBox = t => `<div class="total-box"><span>Total</span> <span>${litresText(t.litres)}</span> <b>${formatMoney(t.amount)}</b></div>`;
const nothing = text => `<p class="hint">${text}</p>`;

function matches(g) {
    const term = dash.search.trim().toLowerCase();
    return !term || String(g.id).includes(term) || g.name.toLowerCase().includes(term);
}

// One day: every person who came, with each entry on its own line.
function dayGroup(data, r, people) {
    const entries = groupEntries(data, r);
    if (dash.group === "dairy") {
        return totalBox(Summary.totals(entries)) +
            (entries.map(e => `<div class="card">${entryRow(e)}</div>`).join("") || nothing("No dairy entries."));
    }
    const groups = Summary.groupByPerson(entries, people).filter(matches);
    const cards = groups.map(g => `
        <button class="card person" data-person="${g.id}">
            <span class="person-name">${personTitle(g)}</span>
            ${g.entries.map(e => entryRow(e)).join("")}
        </button>`).join("");
    return totalBox(Summary.totals(groups.flatMap(g => g.entries))) + (cards || nothing("No entries."));
}

// Fortnight, month or custom dates: one line per person, tap for every entry.
function rangeGroup(data, r, people) {
    const entries = groupEntries(data, r);
    if (dash.group === "dairy") {
        const sorted = entries.slice().sort((a, b) => b.date.localeCompare(a.date) || b.shift.localeCompare(a.shift));
        return totalBox(Summary.totals(sorted)) +
            (sorted.map(e => `<div class="card">${entryRow(e, true)}</div>`).join("") || nothing("No dairy entries."));
    }
    const groups = Summary.groupByPerson(entries, people).filter(matches);
    const cards = groups.map(g => `
        <button class="card person" data-person="${g.id}">
            <span class="person-name">${personTitle(g)}</span>
            <span class="person-total"><span>${litresText(g.litres)}</span> <b>${formatMoney(g.amount)}</b></span>
        </button>`).join("");
    return totalBox(Summary.totals(groups.flatMap(g => g.entries))) + (cards || nothing("No entries."));
}

// One AM or PM line inside a cow or buffalo box.
function shiftLine(shift, t) {
    const chip = `<span class="chip ${shift.toLowerCase()}">${shift}</span>`;
    if (!t.count) return `<div class="line">${chip} <span class="none">No entries</span></div>`;
    const rate = t.low === t.high ? t.low : `${t.low} to ${t.high}`;
    const fat = dash.group === "supplier" ? ` <span>Fat ${num(t.fat, 1)}</span>` : "";
    return `<div class="line">${chip} <span>${litresText(t.litres)}</span>${fat} <span>Rate ${rate}</span> <b>${formatMoney(t.amount)}</b></div>`;
}

function personView(data, r, people) {
    const g = Summary.groupByPerson(groupEntries(data, r), people).find(x => String(x.id) === dash.person);
    if (!g) return nothing("No entries for these dates.");
    const balance = dash.group === "customer" && people.find(p => p.id === g.id);
    const milks = Summary.byMilk(g.entries).map(m => `
        <div class="card milk-card ${m.milk}">
            <div class="milk-head"><span>${icon(m.milk)} ${milkName(m.milk)}</span> <span>${litresText(m.all.litres)}</span> <b>${formatMoney(m.all.amount)}</b></div>
            ${["AM", "PM"].filter(s => dash.shift === "all" || dash.shift === s).map(s => shiftLine(s, m[s])).join("")}
        </div>`).join("");
    return `<div class="card">
            <div class="person-name">${personTitle(g)}</div>
            ${balance ? `<div class="line">Balance to pay now: <b>${formatMoney(balance.balance)}</b></div>` : ""}
        </div>` + milks + totalBox(g) + g.entries.map(e => `<div class="card">${entryRow(e, true)}</div>`).join("");
}

async function renderDashboard() {
    await store.ready;
    const body = byId("dashBody");
    const r = dashRange();
    const data = dashData();

    document.querySelectorAll("#home [data-kind]").forEach(b => b.classList.toggle("active", b.dataset.kind === dash.kind));
    byId("customRange").hidden = dash.kind !== "custom";
    byId("periodNav").hidden = dash.kind === "custom";
    byId("periodTitle").textContent = rangeTitle(r);
    byId("nextPeriod").disabled = dash.offset >= 0;
    byId("dashBack").hidden = !dash.group;
    byId("dashSearch").hidden = !dash.group || dash.group === "dairy" || !!dash.person;

    if (!dash.group) {
        byId("dashHeading").textContent = "";
        body.innerHTML = dashFilters() + mainTable(data, r);
        return;
    }
    byId("dashHeading").textContent = GROUPS[dash.group].label;
    const people = dash.group === "dairy" ? [] : store.people(dash.group);
    body.innerHTML = dashFilters() + (dash.person ? personView(data, r, people)
        : r.start === r.end ? dayGroup(data, r, people)
            : rangeGroup(data, r, people));
}

// Returns false when the dashboard is already on its first screen.
function dashBack() {
    if (dash.person) dash.person = null;
    else if (dash.group) dash.group = null;
    else return false;
    renderDashboard();
    return true;
}

function exportDashboard() {
    const r = dashRange();
    const data = dashData();
    let csv = "Type,Date,Shift,ID,Name,Milk,Litres,Fat,SNF,Rate,Amount\n";
    for (const type of dash.group ? [dash.group] : Object.keys(GROUPS)) {
        const names = type === "dairy" ? new Map() : new Map(store.people(type).map(p => [p.id, p.name]));
        const list = Summary.within(listOf(data, type), r.start, r.end);
        (dash.group ? byChosenShift(list) : list)
            .filter(e => !dash.person || String(e.person_id ?? "cash") === dash.person)
            .sort((a, b) => a.date.localeCompare(b.date) || a.shift.localeCompare(b.shift))
            .forEach(e => {
                const name = type === "dairy" ? "" : e.person_id === undefined ? "Cash" : names.get(e.person_id) || "(removed)";
                csv += [type, e.date, e.shift, e.person_id ?? "", csvText(name), e.milk_type || "", e.litres,
                    e.fat ?? "", e.snf ?? "", e.rate ?? "", num(e.amount)].join(",") + "\n";
            });
    }
    saveFile(`${dash.group || "summary"}_${r.start}_to_${r.end}.csv`, "text/csv", csv);
}

// ---------- DAILY CHECK ----------
const CHECK_TEXT = {
    ok: ["good", "check", "The milk adds up", ""],
    high: ["bad", "warning", "Margin is too high", "A supplier entry may be missing or typed too small, or a sale or dairy amount typed too large."],
    low: ["bad", "warning", "Margin is too low", "A customer, cash or dairy amount may be missing, or a supplier amount typed too large."],
    waiting: ["wait", "dairy", "Dairy entry not added yet", "Add the dairy entry for this session to complete the check."],
    empty: ["wait", "check", "Nothing recorded", "There are no entries for this session."]
};

async function renderCheck() {
    await store.ready;
    const date = byId("checkDate").value || localDay();
    const shift = checkShift || nowShift();
    document.querySelectorAll("#check [data-shift]").forEach(b => b.classList.toggle("active", b.dataset.shift === shift));

    const data = dashData();
    const c = Summary.dailyCheck(data, date, shift);
    const [kind, mark, title, advice] = CHECK_TEXT[c.status];
    const line = (label, t, sign) => `<div class="check-line"><span>${label} <small>(${t.count})</small></span><span>${sign}${litresText(t.litres)}</span></div>`;
    const missing = Summary.missingSuppliers(data.supplier, store.people("supplier"), date, shift);

    byId("checkBody").innerHTML = `
        <div class="verdict ${kind}">${icon(mark)}<div><strong>${title}</strong>${advice ? `<div>${advice}</div>` : ""}</div></div>
        <div class="card">
            ${line("Sold to customers", c.regular, "")}
            ${line("Cash sales", c.cash, "+ ")}
            ${line("Sent to dairy", c.dairy, "+ ")}
            ${line("Collected from suppliers", c.collected, "&minus; ")}
            <div class="check-line margin"><span>Margin</span><span>${litresText(c.margin)}</span></div>
            <div class="check-line"><span>Expected (samples)</span><span>about ${litresText(c.expected)}</span></div>
        </div>
        <h3>Not entered yet</h3>
        ${missing.length
        ? `<p class="hint">These suppliers usually come in the ${shift}:</p>` + missing.map(s => `<div class="card">${s.id} &middot; ${escapeHtml(s.name)}</div>`).join("")
        : nothing("No regular supplier is missing.")}`;
}

function attachDashboardEvents() {
    byId("home").addEventListener("click", e => {
        const button = e.target.closest("button");
        if (!button || button.disabled) return;
        const d = button.dataset;
        if (button.id === "dashBack") return void dashBack();
        if (button.id === "dashExport") return exportDashboard();
        if (d.kind) {
            Object.assign(dash, { kind: d.kind, offset: 0, person: null });
            if (d.kind === "custom" && !dash.custom.start) {
                dash.custom = Summary.periodRange("fortnight", 0, localDay());
                byId("customStart").value = dash.custom.start;
                byId("customEnd").value = dash.custom.end;
            }
        } else if (d.group) {
            Object.assign(dash, { group: d.group, person: null, search: "", shift: "all" });
            byId("dashSearch").value = "";
        } else if (d.person) dash.person = d.person;
        else if (d.shift) dash.shift = d.shift;
        else if (d.milk) dash.milk = d.milk;
        else if (button.id === "prevPeriod") dash.offset--;
        else if (button.id === "nextPeriod") dash.offset++;
        else return;
        renderDashboard();
    });
    byId("dashSearch").addEventListener("input", e => { dash.search = e.target.value; renderDashboard(); });
    ["customStart", "customEnd"].forEach(id => byId(id).addEventListener("change", () => {
        const start = byId("customStart").value, end = byId("customEnd").value;
        if (start && end) dash.custom = { start, end };
        renderDashboard();
    }));

    byId("checkDate").addEventListener("change", renderCheck);
    byId("check").addEventListener("click", e => {
        const button = e.target.closest("[data-shift]");
        if (!button) return;
        checkShift = button.dataset.shift;
        renderCheck();
    });
}
