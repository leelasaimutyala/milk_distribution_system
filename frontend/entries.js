// The entry lists on the Supplier and Customer pages: filters, edit and delete.
const entryFilter = {
    supplier: { view: "recent", milk: "all" },
    customer: { view: "recent", milk: "all" }
};
const editing = { supplier: null, customer: null }; // the entry open in each form
const RECENT = 5;
const NAME_LENGTH = 9;

const shortName = name => name.length > NAME_LENGTH ? name.slice(0, NAME_LENGTH - 1).trimEnd() + "…" : name;

function filterBar(attribute, chosen, options) {
    return `<div class="filters">${options.map(([value, label]) =>
        `<button class="${value === chosen ? "active" : ""}" data-${attribute}="${value}">${label}</button>`).join("")}</div>`;
}

const MILK_OPTIONS = [["all", "Cow + Buffalo"], ["cow", "Cow"], ["buffalo", "Buffalo"]];

// Entries of a page, cash sales included for customers.
function pageEntries(type) {
    const list = store.transactions(type);
    return type === "customer" ? list.concat(store.cashSales()) : list;
}

const isCash = e => e.person_id === undefined;

function personName(type, e) {
    if (isCash(e)) return "Cash";
    const map = type === "supplier" ? suppliersMap : customersMap;
    return map[e.person_id] || "(removed)";
}

function entryCard(type, e) {
    const icon = n => `<svg class="icon" aria-hidden="true"><use href="#i-${n}"/></svg>`;
    const who = isCash(e)
        ? `<span class="chip">Cash</span>`
        : `<span><b>${e.person_id}</b></span> <span>${escapeHtml(shortName(personName(type, e)))}</span>`;
    const parts = [
        `<span class="chip ${e.shift.toLowerCase()}">${e.shift}</span>`,
        `<span>${e.milk_type === "cow" ? "CM" : "BM"}</span>`,
        `<span>${e.litres}L</span>`,
        type === "supplier" ? `<span>${Number(e.fat).toFixed(1)}%</span>` : "",
        `<span><b>₹${Number(e.amount).toFixed(2)}</b></span>`
    ];
    return `
        <div class="card entry-card">
            <div class="entry-text">${who} ${parts.join(" ")}</div>
            <button class="row-btn" data-edit="${e.id}" aria-label="Edit">${icon("edit")}</button>
            <button class="row-btn delete" data-delete="${e.id}" aria-label="Delete">${icon("clear")}</button>
        </div>`;
}

async function renderEntries(type) {
    await store.ready;
    const date = byId(type + "Date").value;
    const filter = entryFilter[type];
    const day = pageEntries(type).filter(e => e.date === date).sort((a, b) => b.created - a.created);
    const shift = filter.view === "AM" || filter.view === "PM" ? filter.view : null;
    const matching = day.filter(e => (!shift || e.shift === shift) && (filter.milk === "all" || e.milk_type === filter.milk));
    const shown = filter.view === "recent" ? matching.slice(0, RECENT) : matching;
    const total = Summary.totals(matching);

    const label = date === localDay() ? "Today's entries" : `Entries for ${Summary.dayLabel(date)}`;
    byId(type + "EntriesTitle").textContent = `${label} (${day.length})`;
    byId(type + "Entries").innerHTML =
        filterBar("view", filter.view, [["recent", `Last ${RECENT}`], ["all", "All"], ["AM", "AM"], ["PM", "PM"]]) +
        filterBar("milk", filter.milk, MILK_OPTIONS) +
        `<div class="total-box"><span>${shown.length < matching.length ? `Total of all ${matching.length}` : `Total (${matching.length})`}</span> <span>${total.litres.toFixed(2)} L</span> <b>${formatMoney(total.amount)}</b></div>` +
        (shown.map(e => entryCard(type, e)).join("") || `<p class="hint">No entries.</p>`);
}

const loadSupplierEntries = () => renderEntries("supplier");
const loadCustomerEntries = () => renderEntries("customer");

function entryStatus(type, message, isError) {
    const box = byId(type + "Status");
    box.innerText = message;
    box.style.color = isError ? "red" : "green";
}

const describeEntry = (type, e) =>
    `${isCash(e) ? "Cash sale" : `${e.person_id} - ${personName(type, e)}`}\n` +
    `${Summary.dayLabel(e.date)} ${e.shift}, ${e.milk_type === "cow" ? "Cow" : "Buffalo"}\n` +
    `${e.litres} L${type === "supplier" ? `, fat ${e.fat}` : ""}, ${formatMoney(e.amount)}`;

async function deleteOne(type, id) {
    const e = pageEntries(type).find(x => x.id === id);
    if (!e || !confirm(`Do you want to delete this entry?\n\n${describeEntry(type, e)}`)) return;
    try {
        const res = await apiFetch(`${API}/transactions/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (!res.ok) throw new Error((await res.json()).detail);
        if (editing[type] && editing[type].id === id) clearForm(type);
        entryStatus(type, "Entry deleted");
    } catch (err) {
        entryStatus(type, "Delete failed: " + err.message, true);
    }
    await renderEntries(type);
    if (type === "customer") await loadCustomers();
}

const clearForm = type => type === "supplier" ? clearSupplierForm() : clearCustomerForm();

function showEditing(type) {
    const e = editing[type];
    byId(type + "EditBanner").hidden = !e;
    if (e) byId(type + "EditBanner").textContent = `Editing: ${describeEntry(type, e).replace(/\n/g, " · ")}`;
    byId(type + "SaveBtn").lastChild.textContent = e ? " SAVE CHANGES" : " SAVE";
    byId(type + "ClearBtn").lastChild.textContent = e ? " CANCEL" : " CLEAR";
    if (type === "customer") byId("customerModeSwitch").hidden = !!e;
}

// Ends an edit, for example after saving or cancelling. Called when a form is cleared.
function stopEditing(type) {
    const was = editing[type];
    if (!was) return;
    editing[type] = null;
    if (type === "customer" && was.cashModeBefore !== undefined) setCashMode(was.cashModeBefore);
    showEditing(type);
}

// Puts an entry back into the form so it can be corrected.
function startEdit(type, id) {
    const e = pageEntries(type).find(x => x.id === id);
    if (!e) return;
    if (!isCash(e) && !(type === "supplier" ? suppliersMap : customersMap)[e.person_id]) {
        alert(`ID ${e.person_id} was removed, so this entry cannot be edited. You can delete it.`);
        return;
    }
    clearForm(type);
    editing[type] = Object.assign({ cashModeBefore: type === "customer" ? cashMode : undefined }, e);
    if (type === "customer") setCashMode(isCash(e));
    byId(type + "Date").value = e.date;
    byId(type + "Litres").value = e.litres;
    if (type === "supplier") byId("supplierFat").value = e.fat;
    if (!isCash(e)) {
        byId(type + "Id").value = e.person_id;
        const name = byId(type + "NameDisplay");
        name.innerText = personName(type, e);
        name.style.color = "green";
    }
    (type === "supplier" ? setSupplierMilk : setCustomerMilk)(e.milk_type);
    (type === "supplier" ? setSupplierShift : setCustomerShift)(e.shift);
    showEditing(type);
    entryStatus(type, "");
    window.scrollTo(0, 0);
}

// "next" is what the form holds now. Asks "change x to y?" before saving.
async function saveEdit(type, next) {
    const old = editing[type];
    const fields = [
        ...(isCash(old) ? [] : [["ID", old.person_id, next.person_id]]),
        ["Date", Summary.dayLabel(old.date), Summary.dayLabel(next.date)],
        ["Shift", old.shift, next.shift],
        ["Milk", old.milk_type, next.milk_type],
        ["Litres", old.litres, next.litres],
        ...(type === "supplier" ? [["Fat", old.fat, next.fat]] : [])
    ].filter(([, a, b]) => String(a) !== String(b));
    if (!fields.length) {
        entryStatus(type, "Nothing was changed", true);
        return;
    }

    try {
        const changed = await store.editEntry(old, next, true); // work out the new amount only
        const lines = fields.map(([label, a, b]) => `${label}: ${a} → ${b}`);
        if (changed.amount.toFixed(2) !== old.amount.toFixed(2)) {
            lines.push(`Amount: ${formatMoney(old.amount)} → ${formatMoney(changed.amount)}`);
        }
        if (!isCash(old)) {
            const others = store.transactions(type).filter(t => t.id !== old.id);
            const usual = Summary.usualLitres(others, Number(next.person_id), next.milk_type);
            if (Summary.isUnusual(next.litres, usual)) {
                lines.push("", `Please check: ID ${next.person_id} usually has about ${usual.toFixed(1)} L.`);
            }
        }
        if (!confirm(`Do you want to change this entry?\n\n${lines.join("\n")}`)) return;

        await store.editEntry(old, next);
        clearForm(type);
        entryStatus(type, "Entry changed");
    } catch (err) {
        entryStatus(type, "NOT changed: " + err.message, true);
        return;
    }
    await renderEntries(type);
    if (type === "customer") await loadCustomers();
}

window.addEventListener("DOMContentLoaded", () => {
    if (location.hash === "#background") return;
    ["supplier", "customer"].forEach(type => {
        byId(type + "Entries").addEventListener("click", e => {
            const button = e.target.closest("button");
            if (!button) return;
            const d = button.dataset;
            if (d.edit) startEdit(type, d.edit);
            else if (d.delete) deleteOne(type, d.delete);
            else {
                if (d.view) entryFilter[type].view = d.view;
                if (d.milk) entryFilter[type].milk = d.milk;
                renderEntries(type);
            }
        });
    });
});
