// The frame around the pages: menu, bottom buttons, light or dark, and the Back button.
let currentPage = "home";

const PAGE_TITLES = {
    home: "Home", "supplier-entry": "Supplier", "customer-entry": "Customer", check: "Daily Check",
    reports: "Reports", dairy: "Dairy", rates: "Rates", suppliers: "People & Payments", import: "Import from Excel", account: "Sync & Users"
};

function setMenu(open) {
    byId("menu").hidden = !open;
    byId("menuShade").hidden = !open;
}

function switchTab(page) {
    currentPage = page;
    document.querySelectorAll(".tab-content").forEach(t => t.classList.toggle("active", t.id === page));
    document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === page));
    byId("pageTitle").textContent = PAGE_TITLES[page];
    setMenu(false);
    window.scrollTo(0, 0);
    refreshScreens();
    // Pick up other phones' entries, without calling Drive on every tap.
    if (Date.now() - (store.meta.lastSync || 0) > 60000) syncNow();
}

// Android's Back button. Returns false when the app may close.
window.goBack = function () {
    if (document.body.classList.contains("logged-out")) return false;
    if (!byId("menu").hidden) setMenu(false);
    else if (currentPage === "home") return dashBack();
    else switchTab("home");
    return true;
};

// ---------- THEME ----------
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

window.applyTheme = function () {
    const choice = localStorage.getItem("theme") || "system";
    const phoneIsDark = window.Android?.isSystemDark ? window.Android.isSystemDark() : darkQuery.matches;
    const dark = choice === "dark" || (choice === "system" && phoneIsDark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    if (window.Android?.setBars) window.Android.setBars(dark);
    document.querySelectorAll("[data-theme-choice]").forEach(b =>
        b.classList.toggle("active", b.dataset.themeChoice === choice));
};

applyTheme();
darkQuery.addEventListener("change", applyTheme);

window.addEventListener("DOMContentLoaded", () => {
    if (location.hash === "#background") return;
    applyTheme();
    attachDashboardEvents();
    byId("menuBtn").addEventListener("click", () => setMenu(byId("menu").hidden));
    byId("menuShade").addEventListener("click", () => setMenu(false));
    byId("homeBtn").addEventListener("click", () => {
        Object.assign(dash, { group: null, person: null, kind: "day", offset: 0 });
        switchTab("home");
    });
    document.querySelectorAll("[data-theme-choice]").forEach(b => b.addEventListener("click", () => {
        localStorage.setItem("theme", b.dataset.themeChoice);
        applyTheme();
    }));
});
