// Login screen, Drive sync status, and the "Sync & Users" tab.
const store = new MilkStore();
const apiFetch = (url, options) => store.apiFetch(url, options);

const LINK_PATTERN = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const SYNC_EVERY_MS = 5 * 60 * 1000; // while the app is open
const AFTER_SAVE_MS = 1500;
let saveTimer = null;
let lastSyncError = null;
let shownDay = localDay();

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => (
        { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
}

// Android's built-in browser view cannot download files, so the app does it.
function saveFile(name, mimeType, text) {
    if (window.Android) {
        window.Android.saveFile(name, mimeType, text);
        return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const byId = id => document.getElementById(id);

function showMessage(id, text, isError) {
    const box = byId(id);
    box.textContent = text;
    box.className = text ? `notification ${isError ? "error" : "success"}` : "";
}

// ---------- LOGIN ----------
function showLogin(message) {
    byId("loginLink").value = store.meta.serverUrl || "";
    byId("loginEmail").value = store.meta.email || "";
    byId("loginCode").value = "";
    byId("codeStep").hidden = true;
    showMessage("loginStatus", message || "", true);
    document.body.classList.add("logged-out");
}

function loginFields() {
    const link = byId("loginLink").value.trim();
    const email = byId("loginEmail").value.trim().toLowerCase();
    if (!LINK_PATTERN.test(link)) {
        throw new Error("Paste the full connection link. It starts with https://script.google.com/macros/s/ and ends with /exec");
    }
    if (!email) throw new Error("Enter your Gmail address");
    return { link, email };
}

async function withButton(buttonId, statusId, work) {
    const button = byId(buttonId);
    button.disabled = true;
    showMessage(statusId, "Please wait...", false);
    try {
        showMessage(statusId, (await work()) || "", false);
    } catch (err) {
        showMessage(statusId, err.message, true);
    } finally {
        button.disabled = false;
    }
}

function sendCode() {
    return withButton("sendCodeBtn", "loginStatus", async () => {
        const { link, email } = loginFields();
        await store.requestCode(link, email);
        byId("codeStep").hidden = false;
        byId("loginCode").focus();
        return `A 6-digit code was sent to ${email}. Check Spam too if you do not see it.`;
    });
}

function verifyCode() {
    return withButton("verifyCodeBtn", "loginStatus", async () => {
        const { link, email } = loginFields();
        const code = byId("loginCode").value.trim();
        if (!/^\d{6}$/.test(code)) throw new Error("Enter the 6-digit code from the email");
        await store.login(link, email, code);
        document.body.classList.remove("logged-out");
        renderAccount();
        syncNow();
    });
}

// ---------- SYNC ----------
async function syncNow() {
    try {
        await store.sync();
    } catch (err) {
        console.warn("Sync failed:", err.code, err.message);
    }
    // Always redraw, even after a partly failed sync: whatever arrived must be visible.
    await refreshScreens();
}

function renderSyncBar(state, err) {
    if (state === "ok") lastSyncError = null;
    if (state === "error") lastSyncError = err;
    const bar = byId("syncBar");
    const waiting = store.dirtyRecords().length;
    const waitingText = `${waiting} change${waiting === 1 ? "" : "s"} saved on this phone, not yet in Drive`;
    let text, kind;
    if (state === "syncing") {
        text = "Syncing with Google Drive...";
        kind = "busy";
    } else if (lastSyncError) {
        text = lastSyncError.code === "offline"
            ? (waiting ? `Offline. ${waitingText}` : "Offline. Showing the last synced data")
            : `Sync problem: ${lastSyncError.message}`;
        kind = lastSyncError.code === "offline" ? "waiting" : "problem";
    } else if (waiting) {
        text = waitingText;
        kind = "waiting";
    } else {
        text = store.meta.lastSync
            ? `All saved to Google Drive, ${new Date(store.meta.lastSync).toLocaleString()}`
            : "Not synced yet";
        kind = "good";
    }
    bar.textContent = text;
    bar.className = kind;
}

store.onStatus = (state, err) => {
    if (err && (err.code === "login" || err.code === "removed")) {
        showLogin(err.message);
        refreshScreens();
    }
    renderSyncBar(state, err);
    renderConflicts();
};

store.onLocalChange = () => {
    renderSyncBar();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(syncNow, AFTER_SAVE_MS);
};

store.onRemoteChange = () => refreshScreens();

// Reloads every list without touching anything being typed into the forms.
function refreshScreens() {
    return Promise.all([
        loadSuppliers(), loadCustomers(), loadRates(),
        loadSupplierEntries(), loadCustomerEntries(), loadDairyEntries(),
        renderDashboard(), renderCheck()
    ]);
}

// ---------- SYNC & USERS TAB ----------
function describeRecord(key, d, deleted) {
    const p = key.split("|");
    if (deleted) return "deleted";
    if (p[0] === "supplier" || p[0] === "customer") return `name "${d.name}"`;
    if (p[0] === "rate") return formatMoney(d.rate);
    return `${d.litres} L, ${formatMoney(d.amount)}`;
}

function titleRecord(key) {
    const p = key.split("|");
    if (p[0] === "cash") return `cash sale, ${p[3]} milk, ${p[1]} ${p[2]}`;
    if (p[0] === "txn") return `${p[1]} ${p[2]}, ${p[3]} milk, ${p[4]} ${p[5]}`;
    if (p[0] === "rate") return `${p[1]} rate (${p[2]})`;
    if (p[0] === "dairy") return `dairy entry ${p[1]} ${p[2]}`;
    return `${p[0]} ${p[1]}`;
}

function renderConflicts() {
    const list = store.conflicts();
    byId("conflictsBox").hidden = list.length === 0;
    byId("conflictsList").innerHTML = list.slice(0, 20).map(r => `
        <div class="card">
            <strong>${escapeHtml(titleRecord(r.k))}</strong><br>
            Kept: ${escapeHtml(describeRecord(r.k, r.d, r.x))} (${escapeHtml(r.by)})<br>
            Replaced: ${escapeHtml(describeRecord(r.k, r.p.d, r.p.x))} (${escapeHtml(r.p.by)})
        </div>`).join("");
}

function renderMembers(res) {
    const row = (email, action) => `
        <div class="supplier-item">
            <div class="supplier-info wrap">${escapeHtml(email)}</div>
            <div class="supplier-actions">${action}</div>
        </div>`;
    byId("membersList").innerHTML = row(res.owner, "<strong>Owner</strong>") + res.members.map(m =>
        row(m, `<button class="delete-btn" data-remove="${escapeHtml(m)}">Remove</button>`)).join("");
}

async function loadMembers() {
    if (!store.meta.isOwner) return;
    try {
        renderMembers(await store.admin("listMembers"));
    } catch (err) {
        showMessage("membersStatus", err.message, true);
    }
}

function renderAccount() {
    byId("accountEmail").textContent = (store.meta.email || "") + (store.meta.isOwner ? " (owner)" : "");
    byId("ownerSection").hidden = !store.meta.isOwner;
    byId("shareLink").value = store.meta.serverUrl || "";
    renderSyncBar();
    renderConflicts();
}

function addMember() {
    return withButton("addMemberBtn", "membersStatus", async () => {
        const email = byId("memberEmail").value.trim().toLowerCase();
        if (!email) throw new Error("Enter an email address");
        renderMembers(await store.admin("addMember", email));
        byId("memberEmail").value = "";
        return `${email} can now log in. Send them the app and the connection link below.`;
    });
}

async function removeMember(email) {
    if (!confirm(`Remove ${email}?\n\nTheir phone will be logged out and its copy of the data erased the next time it connects.`)) return;
    try {
        renderMembers(await store.admin("removeMember", email));
        showMessage("membersStatus", `${email} was removed`, false);
    } catch (err) {
        showMessage("membersStatus", err.message, true);
    }
}

async function logoutNow() {
    await syncNow();
    const waiting = store.dirtyRecords().length;
    const warning = waiting
        ? `WARNING: ${waiting} change(s) have not reached Google Drive and will be LOST.\n\nLog out anyway?`
        : "Log out? Everything is saved in Google Drive.";
    if (!confirm(warning)) return;
    await store.logout();
    showLogin();
    refreshScreens();
}

async function importBackupFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
        const count = await store.importBackup(await file.text());
        await refreshScreens();
        showMessage("backupStatus", `${count} record(s) added`, false);
    } catch (err) {
        showMessage("backupStatus", err.message, true);
    }
}

// The app can stay open overnight: do not save today's milk under yesterday's date.
function startNewDay() {
    if (shownDay === localDay()) return;
    shownDay = localDay();
    setToday();
    setDefaultShifts();
    refreshScreens();
}

function attachAccountEvents() {
    byId("sendCodeBtn").addEventListener("click", sendCode);
    byId("verifyCodeBtn").addEventListener("click", verifyCode);
    byId("syncNowBtn").addEventListener("click", syncNow);
    byId("logoutBtn").addEventListener("click", logoutNow);
    byId("addMemberBtn").addEventListener("click", addMember);
    byId("membersList").addEventListener("click", e => {
        if (e.target.dataset.remove) removeMember(e.target.dataset.remove);
    });
    byId("shareLinkBtn").addEventListener("click", () => {
        if (window.Android) window.Android.shareText(store.meta.serverUrl);
        else navigator.clipboard.writeText(store.meta.serverUrl);
    });
    byId("exportBackupBtn").addEventListener("click", () =>
        saveFile(`milk_backup_${localDay()}.json`, "application/json", store.exportBackup()));
    byId("importBackupBtn").addEventListener("click", () => byId("importBackupFile").click());
    byId("importBackupFile").addEventListener("change", importBackupFile);
    document.querySelector('[data-tab="account"]').addEventListener("click", loadMembers);

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        startNewDay();
        syncNow();
    });
    window.addEventListener("online", syncNow);
    setInterval(() => { if (!document.hidden) syncNow(); }, SYNC_EVERY_MS);
}

async function startAccount() {
    attachAccountEvents();
    try {
        await store.ready;
    } catch (err) {
        showLogin("This phone's storage could not be opened: " + err.message);
        return;
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (store.meta.token) {
        document.body.classList.remove("logged-out");
        renderAccount();
        syncNow();
    } else {
        showLogin();
    }
}

// The Android app opens the page as index.html#background every few hours.
async function runBackgroundSync() {
    store.onStatus = store.onLocalChange = store.onRemoteChange = () => {};
    try {
        await store.ready;
        await store.sync();
    } catch (err) {
        console.warn("Background sync failed:", err.message);
    } finally {
        if (window.Android) window.Android.backgroundDone();
    }
}
