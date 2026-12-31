// The "Import from Excel" page: choose a file, check the preview, then save.
let pending = null; // what the preview on screen would save

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december"];
const plural = (n, word, many) => `${n} ${n === 1 ? word : many || word + "s"}`;

function listProblems(problems) {
    if (!problems.length) return "";
    const more = problems.length > 8 ? `<li>and ${problems.length - 8} more</li>` : "";
    return `<p><strong>Left out:</strong></p><ul>${problems.slice(0, 8).map(p => `<li>${escapeHtml(p)}</li>`).join("")}${more}</ul>`;
}

function showPreview(html, plan) {
    pending = plan;
    byId("importPreview").innerHTML = `<div class="card">${html}
        ${plan ? `<div class="row"><button id="importConfirm" class="save">Save to app</button><button id="importCancel" class="clear">Cancel</button></div>` : ""}
    </div>`;
    byId("importPreview").scrollIntoView({ block: "nearest" });
}

function previewPeople(rows, type) {
    const plan = Importer.planPeople(rows, type, store.people(type));
    const label = type === "supplier" ? "suppliers" : "customers";
    const lines = [...plan.add.map(p => `<li>New: ${p.id} &middot; ${escapeHtml(p.name)}</li>`),
        ...plan.rename.map(p => `<li>Rename ${p.id}: ${escapeHtml(p.old)} &rarr; ${escapeHtml(p.name)}</li>`)];
    const changes = plan.add.length + plan.rename.length;
    showPreview(`<h3>${plural(plan.add.length, "new " + label.slice(0, -1), "new " + label)}, ${plural(plan.rename.length, "rename")}</h3>
        ${plan.same ? `<p>${plan.same} already in the app.</p>` : ""}
        <ul class="import-list">${lines.join("")}</ul>${listProblems(plan.problems)}`,
        changes ? { people: plan.add.concat(plan.rename), entries: [], dairy: [] } : null);
}

// The month the file is probably for: its name if it has a month, else this month.
function guessMonth(fileName) {
    const today = localDay();
    const found = MONTH_NAMES.findIndex(m => fileName.toLowerCase().includes(m.slice(0, 3)));
    if (found < 0) return today.slice(0, 7);
    let year = Number((fileName.match(/20\d\d/) || [today.slice(0, 4)])[0]);
    const month = `${year}-${String(found + 1).padStart(2, "0")}`;
    return month > today.slice(0, 7) ? `${year - 1}${month.slice(4)}` : month;
}

let milkSheet = null;

function chooseMilkOptions(rows, fileName) {
    milkSheet = Importer.readMilkSheet(rows);
    const block = i => {
        if (!milkSheet.ids[i].length) return "";
        const milk = i === 0 ? "buffalo" : "cow";
        const rate = milkSheet.rates[i] || store.rate(milk, "supplier");
        return `<fieldset>
            <legend>${i === 0 ? "Left of Dairy" : "Right of Dairy"}: IDs ${milkSheet.ids[i].slice(0, 8).join(", ")}${milkSheet.ids[i].length > 8 ? "…" : ""}</legend>
            <label>Milk type</label>
            <select id="importMilk${i}">
                <option value="buffalo"${milk === "buffalo" ? " selected" : ""}>Buffalo</option>
                <option value="cow"${milk === "cow" ? " selected" : ""}>Cow</option>
            </select>
            <label>Rate ${milkSheet.rates[i] ? "(from the sheet)" : "(from the app)"}</label>
            <input id="importRate${i}" type="number" step="0.01" min="0" value="${rate}">
        </fieldset>`;
    };
    pending = null;
    byId("importPreview").innerHTML = `<div class="card">
        <h3>${plural(milkSheet.entries.length, "milk entry", "milk entries")} and ${plural(milkSheet.dairy.length, "dairy entry", "dairy entries")} found</h3>
        ${milkSheet.entries.length + milkSheet.dairy.length === 0
        ? `<p>This sheet has no litres filled in, so there is nothing to import. Fill it in and choose it again.</p>`
        : `<label>Month of this sheet</label>
        <input id="importMonth" type="month" value="${guessMonth(fileName)}">
        ${block(0)}${block(1)}
        <button id="importCheck" class="save">Show preview</button>`}
    </div>`;
}

function previewMilk() {
    const month = byId("importMonth").value;
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Choose the month");
    const pick = (id, fallback) => byId(id) ? byId(id).value : fallback;
    const plan = Importer.planMilk(milkSheet, {
        month, today: localDay(),
        milk: [pick("importMilk0", "buffalo"), pick("importMilk1", "cow")],
        rate: [Number(pick("importRate0", 1)), Number(pick("importRate1", 1))]
    }, store.people("supplier"), key => !!store.live(key));

    const name = `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
    showPreview(`<h3>Ready to import into ${name.charAt(0).toUpperCase() + name.slice(1)}</h3>
        <p><strong>${plural(plan.entries.length, "supplier entry", "supplier entries")}</strong>: ${plan.litres} L, ${formatMoney(plan.amount)}</p>
        <p>${plural(plan.dairy.length, "dairy entry", "dairy entries")}</p>
        ${plan.skipped ? `<p>${plan.skipped} already in the app, not changed.</p>` : ""}
        ${plan.add.length ? `<p>${plural(plan.add.length, "supplier")} not in the app yet will be added as "Supplier 5" and so on. Upload the supplier list to give them names.</p>` : ""}
        ${listProblems(plan.problems)}`,
        plan.count ? { people: plan.add, entries: plan.entries, dairy: plan.dairy } : null);
}

async function readImportFile(input) {
    const file = input.files[0];
    const kind = input.dataset.import;
    input.value = "";
    if (!file) return;
    showMessage("importStatus", "Reading the file...", false);
    try {
        await store.ready;
        const rows = await Xlsx.readSheet(await file.arrayBuffer());
        if (kind === "milk") chooseMilkOptions(rows, file.name);
        else previewPeople(rows, kind);
        showMessage("importStatus", "", false);
    } catch (err) {
        byId("importPreview").innerHTML = "";
        showMessage("importStatus", err.message, true);
    }
}

async function saveImport() {
    const plan = pending;
    if (!plan) return;
    pending = null; // a second tap must not save twice
    try {
        const count = await store.applyImport(plan);
        byId("importPreview").innerHTML = "";
        showMessage("importStatus", `${plural(count, "record")} saved`, false);
    } catch (err) {
        showMessage("importStatus", "NOT saved: " + err.message, true);
    }
    renderUndo();
    await refreshScreens();
}

async function undoImport() {
    if (!confirm("Undo the last import? Everything it added is removed again.")) return;
    try {
        const count = await store.undoImport();
        showMessage("importStatus", `${plural(count, "record")} removed or restored`, false);
    } catch (err) {
        showMessage("importStatus", err.message, true);
    }
    renderUndo();
    await refreshScreens();
}

function renderUndo() {
    byId("importUndo").hidden = !(store.meta.lastImport && store.meta.lastImport.length);
}

window.addEventListener("DOMContentLoaded", () => {
    if (location.hash === "#background") return;
    const page = byId("import");
    page.addEventListener("change", e => {
        if (e.target.dataset.import) readImportFile(e.target);
    });
    page.addEventListener("click", e => {
        const button = e.target.closest("button");
        if (!button) return;
        if (button.dataset.choose) byId(button.dataset.choose).click();
        else if (button.id === "importCheck") {
            try {
                previewMilk();
                showMessage("importStatus", "", false);
            } catch (err) {
                showMessage("importStatus", err.message, true);
            }
        } else if (button.id === "importConfirm") saveImport();
        else if (button.id === "importCancel") { pending = null; byId("importPreview").innerHTML = ""; }
        else if (button.id === "importUndo") undoImport();
    });
    store.ready.then(renderUndo);
});
