// On-phone database, business rules and Google Drive sync.
//
// The screens in app.js still talk to "/suppliers/", "/transactions/" etc., but
// apiFetch() answers those requests from the phone's own database, using the same
// rules the FastAPI backend had. sync() exchanges changes with the script in
// drive-backend/Code.gs.
//
// A stored record is {k: key, d: data, t: edited time, x: 1 if deleted,
// r: server revision it is based on, dirty: 1 if not yet sent, by, p}.
(function (root) {
    "use strict";

    const DEFAULT_RATES = {
        "cow|supplier": 62, "buffalo|supplier": 60, "cow|customer": 62, "buffalo|customer": 60
    };
    const PUSH_BATCH = 300;
    const ID = /^[1-9]\d{0,11}$/;
    const DAY = /^\d{4}-\d{2}-\d{2}$/;

    class HttpError extends Error {
        constructor(status, message) { super(message); this.status = status; }
    }

    class ServerError extends Error {
        constructor(code, message) { super(message); this.code = code; }
    }

    function localDay(date) {
        const d = date || new Date();
        const pad = n => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    // The server may return a record's fields in another order.
    const sortKeys = d => Object.keys(d).sort().map(k => [k, d[k]]);

    function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100 || 0; }

    // ---------- STORAGE ----------
    class IndexedDbStorage {
        open() {
            if (!this.opening) {
                this.opening = new Promise((resolve, reject) => {
                    const req = indexedDB.open("milk_app_data", 1);
                    req.onupgradeneeded = () => {
                        req.result.createObjectStore("records", { keyPath: "k" });
                        req.result.createObjectStore("meta");
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
            }
            return this.opening;
        }

        async load() {
            const db = await this.open();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(["records", "meta"], "readonly");
                const records = tx.objectStore("records").getAll();
                const meta = tx.objectStore("meta").get("meta");
                tx.oncomplete = () => resolve({ records: records.result, meta: meta.result || {} });
                tx.onerror = tx.onabort = () => reject(tx.error);
            });
        }

        // All-or-nothing: either every record and the meta are stored, or none are.
        async save(records, meta, clearFirst) {
            const db = await this.open();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(["records", "meta"], "readwrite");
                const store = tx.objectStore("records");
                if (clearFirst) store.clear();
                records.forEach(r => store.put(r));
                if (meta) tx.objectStore("meta").put(meta, "meta");
                tx.oncomplete = () => resolve();
                tx.onerror = tx.onabort = () => reject(tx.error || new Error("Could not save on this phone"));
            });
        }
    }

    // ---------- STORE ----------
    class MilkStore {
        constructor(options) {
            const o = options || {};
            this.storage = o.storage || new IndexedDbStorage();
            this.fetch = o.fetch || ((...args) => root.fetch(...args));
            this.now = o.now || (() => Date.now());
            this.records = new Map();
            this.meta = {};
            this.onLocalChange = () => {};
            this.onRemoteChange = () => {};
            this.onStatus = () => {};
            this.syncing = null;
            this.ready = this.init();
        }

        async init() {
            const { records, meta } = await this.storage.load();
            records.forEach(r => this.records.set(r.k, r));
            this.meta = Object.assign({ known: {} }, meta);
        }

        async saveMeta(changes) {
            const meta = Object.assign({}, this.meta, changes);
            await this.storage.save([], meta);
            this.meta = meta;
        }

        live(key) {
            const r = this.records.get(key);
            return r && !r.x ? r : null;
        }

        *ofType(type) {
            for (const r of this.records.values()) {
                if (!r.x && r.k.startsWith(type + "|")) yield { parts: r.k.split("|"), d: r.d, rec: r };
            }
        }

        dirtyRecords() { return [...this.records.values()].filter(r => r.dirty); }

        async write(key, data, deleted) {
            const old = this.records.get(key);
            const rec = { k: key, d: data, t: Math.max(this.now(), old ? old.t + 1 : 0), r: old ? old.r : 0, dirty: 1 };
            if (deleted) rec.x = 1;
            await this.storage.save([rec]);
            this.records.set(key, rec);
            this.onLocalChange();
            return rec;
        }

        // ---------- BUSINESS RULES (ported from backend/app) ----------
        rate(milk, person) {
            const rec = this.live(`rate|${milk}|${person}`);
            return rec ? rec.d.rate : DEFAULT_RATES[`${milk}|${person}`];
        }

        // Calculated from entries and payments, never stored, so two phones adding
        // entries for the same customer cannot overwrite each other's balance.
        balances() {
            const totals = new Map();
            for (const c of this.ofType("customer")) {
                totals.set(Number(c.parts[1]), { g: c.d.g || 0, sum: c.d.opening || 0 });
            }
            for (const t of this.ofType("txn")) {
                if (t.parts[1] !== "customer") continue;
                const c = totals.get(Number(t.parts[2]));
                if (c && c.g === (t.d.g || 0)) c.sum += t.d.amount;
            }
            for (const p of this.ofType("payment")) {
                const c = totals.get(p.d.customer_id);
                if (c && c.g === (p.d.g || 0)) c.sum -= p.d.amount;
            }
            const out = new Map();
            totals.forEach((v, id) => out.set(id, round2(v.sum)));
            return out;
        }

        people(type) {
            const balances = type === "customer" ? this.balances() : null;
            const list = [];
            for (const p of this.ofType(type)) {
                const person = { id: Number(p.parts[1]), name: p.d.name };
                if (balances) person.balance = balances.get(person.id);
                list.push(person);
            }
            return list.sort((a, b) => a.id - b.id);
        }

        async addPerson(type, body) {
            const label = type === "supplier" ? "Supplier" : "Customer";
            const name = String(body.name || "").trim();
            if (!ID.test(String(body.id))) throw new HttpError(400, "ID must be a whole number above 0");
            if (!name || name.length > 100) throw new HttpError(400, "Please enter a name (up to 100 letters)");
            const key = `${type}|${body.id}`;
            if (this.live(key)) throw new HttpError(400, `${label} already exists`);
            const data = { name };
            if (type === "customer") {
                // "g" separates a re-used ID from the deleted customer's old balance.
                const old = this.records.get(key);
                data.g = old ? ((old.d && old.d.g) || 0) + 1 : 0;
                data.opening = 0;
            }
            await this.write(key, data);
            return { id: Number(body.id), name };
        }

        async deletePerson(type, id) {
            const rec = this.live(`${type}|${id}`);
            if (!rec) throw new HttpError(404, `${type === "supplier" ? "Supplier" : "Customer"} not found`);
            await this.write(rec.k, type === "customer" ? { g: rec.d.g || 0 } : {}, true);
            return { message: "Deleted" };
        }

        asTransaction(t) {
            return {
                id: t.rec.k, person_type: t.parts[1], person_id: Number(t.parts[2]), milk_type: t.parts[3],
                date: t.parts[4], shift: t.parts[5], litres: t.d.litres, fat: t.d.fat,
                amount: t.d.amount, rate: t.d.rate, created: t.d.c || 0
            };
        }

        transactions(personType) {
            const list = [];
            for (const t of this.ofType("txn")) {
                if (!personType || t.parts[1] === personType) list.push(this.asTransaction(t));
            }
            return list.sort((a, b) => a.created - b.created);
        }

        async addTransaction(b) {
            if (!["supplier", "customer"].includes(b.person_type)) throw new HttpError(400, "Invalid person type");
            if (!["cow", "buffalo"].includes(b.milk_type)) throw new HttpError(400, "Invalid milk type");
            if (!["AM", "PM"].includes(b.shift)) throw new HttpError(400, "Invalid shift");
            const date = b.date || localDay();
            if (!DAY.test(date)) throw new HttpError(400, "Invalid date");
            if (!(b.litres > 0)) throw new HttpError(400, "Invalid litres");
            const fat = b.fat || 0;
            if (!(fat >= 0)) throw new HttpError(400, "Invalid fat");

            const person = this.live(`${b.person_type}|${b.person_id}`);
            if (!person) {
                const label = b.person_type === "supplier" ? "Supplier" : "Customer";
                throw new HttpError(400, `${label} ID not found. Add the ${b.person_type} first.`);
            }
            const key = `txn|${b.person_type}|${b.person_id}|${b.milk_type}|${date}|${b.shift}`;
            if (this.live(key)) {
                throw new HttpError(400, `Transaction already exists for ${b.person_type} ${b.person_id} on ${date} ${b.shift} with ${b.milk_type} milk`);
            }
            const rate = this.rate(b.milk_type, b.person_type);
            const amount = b.person_type === "customer" ? b.litres * rate : (b.litres * fat * rate) / 10;
            const rec = await this.write(key, { litres: b.litres, fat, amount, rate, g: person.d.g || 0, c: this.now() });
            return this.asTransaction({ parts: key.split("|"), d: rec.d, rec });
        }

        // Cash customers have no ID, so there can be any number of sales in a session.
        cashSales() {
            const list = [];
            for (const s of this.ofType("cash")) {
                list.push({
                    id: s.rec.k, date: s.parts[1], shift: s.parts[2], milk_type: s.parts[3],
                    litres: s.d.litres, rate: s.d.rate, amount: s.d.amount, created: s.d.c || 0
                });
            }
            return list.sort((a, b) => a.created - b.created);
        }

        async addCash(b) {
            if (!["cow", "buffalo"].includes(b.milk_type)) throw new HttpError(400, "Invalid milk type");
            if (!["AM", "PM"].includes(b.shift)) throw new HttpError(400, "Invalid shift");
            const date = b.date || localDay();
            if (!DAY.test(date)) throw new HttpError(400, "Invalid date");
            if (!(b.litres > 0)) throw new HttpError(400, "Invalid litres");
            const rate = this.rate(b.milk_type, "customer");
            const key = `cash|${date}|${b.shift}|${b.milk_type}|${root.crypto.randomUUID()}`;
            await this.write(key, { litres: b.litres, rate, amount: b.litres * rate, c: this.now() });
            return { id: key, amount: b.litres * rate };
        }

        async deleteTransaction(id) {
            if (!/^(txn|cash)\|/.test(id) || !this.live(id)) throw new HttpError(404, "Not found");
            await this.write(id, {}, true);
            return { message: "Deleted" };
        }

        async addPayment(b) {
            const customer = this.live(`customer|${b.customer_id}`);
            if (!customer) throw new HttpError(404, "Customer not found");
            if (!(b.amount > 0)) throw new HttpError(400, "Invalid amount");
            await this.write(`payment|${root.crypto.randomUUID()}`, {
                customer_id: Number(b.customer_id), amount: b.amount, date: localDay(), g: customer.d.g || 0, c: this.now()
            });
            return { message: "Payment recorded" };
        }

        dairyEntries() {
            const list = [];
            for (const e of this.ofType("dairy")) {
                list.push({ date: e.parts[1], shift: e.parts[2], litres: e.d.litres, fat: e.d.fat, snf: e.d.snf, amount: e.d.amount });
            }
            return list.sort((a, b) => b.date.localeCompare(a.date) || a.shift.localeCompare(b.shift));
        }

        async addDairy(b) {
            if (!DAY.test(b.date) || !["AM", "PM"].includes(b.shift)) throw new HttpError(400, "Invalid date or shift");
            if (![b.litres, b.fat, b.snf, b.amount].every(n => n > 0)) throw new HttpError(400, "Please enter valid values");
            const key = `dairy|${b.date}|${b.shift}`;
            if (this.live(key)) throw new HttpError(400, `A dairy entry already exists for ${b.date} ${b.shift}`);
            await this.write(key, { litres: b.litres, fat: b.fat, snf: b.snf, amount: b.amount });
            return b;
        }

        async updateRate(milk, person, body) {
            const oldRate = this.rate(milk, person);
            if (!oldRate) throw new HttpError(404, `Rate for ${milk} (${person}) not found`);
            if (!(body.rate > 0)) throw new HttpError(400, "Invalid rate");
            await this.write(`rate|${milk}|${person}`, { rate: body.rate });
            return { message: "Rate updated", milk_type: milk, person_type: person, old_rate: oldRate, new_rate: body.rate };
        }

        report(start, end) {
            if (!DAY.test(start) || !DAY.test(end)) throw new HttpError(422, "Invalid dates");
            const out = {};
            for (const type of ["supplier", "customer"]) {
                const people = new Map(this.people(type).map(p => [p.id, p]));
                const groups = new Map();
                const details = [];
                for (const t of this.transactions(type)) {
                    const person = people.get(t.person_id);
                    if (!person || t.date < start || t.date > end) continue;
                    if (!groups.has(person.id)) {
                        groups.set(person.id, {
                            id: person.id, name: person.name, AM: { litres: 0, amount: 0 }, PM: { litres: 0, amount: 0 }
                        });
                    }
                    const cell = groups.get(person.id)[t.shift];
                    cell.litres += t.litres;
                    cell.amount += t.amount;
                    details.push({
                        date: t.date, shift: t.shift, litres: t.litres, fat: t.fat, amount: t.amount,
                        [`${type}_id`]: person.id, name: person.name
                    });
                }
                const breakdown = [...groups.values()].sort((a, b) => a.id - b.id);
                out[`${type}s`] = breakdown.map(g => ({
                    id: g.id, name: g.name, litres: g.AM.litres + g.PM.litres, amount: g.AM.amount + g.PM.amount
                }));
                out[`${type}_breakdown`] = breakdown;
                out[`${type}_details`] = details.sort((a, b) => b.date.localeCompare(a.date) || a.shift.localeCompare(b.shift));
            }
            const cash = this.cashSales().filter(s => s.date >= start && s.date <= end);
            if (cash.length) {
                out.cash = cash.sort((a, b) => b.date.localeCompare(a.date) || a.shift.localeCompare(b.shift));
            }
            out.balances = this.people("customer").map(c => ({ id: c.id, name: c.name, balance: c.balance }));
            out.dairy = {};
            for (const e of this.dairyEntries()) {
                if (e.date < start || e.date > end) continue;
                out.dairy[e.date] = out.dairy[e.date] || { AM: null, PM: null };
                out.dairy[e.date][e.shift] = { litres: e.litres, fat: e.fat, snf: e.snf, amount: e.amount };
            }
            return out;
        }

        // Corrects an entry. The date, shift, milk and ID are part of a record's name,
        // so changing one of them removes the old record and writes a new one, in one step.
        // "old" is the entry as it was shown; with preview, nothing is saved.
        async editEntry(old, next, preview) {
            const rec = this.live(old.id);
            const cash = old.id.startsWith("cash|");
            if (!rec || rec.d.litres !== old.litres || rec.d.amount !== old.amount) {
                throw new HttpError(409, "This entry was changed or deleted meanwhile. Open it again.");
            }
            if (!["cow", "buffalo"].includes(next.milk_type)) throw new HttpError(400, "Invalid milk type");
            if (!["AM", "PM"].includes(next.shift)) throw new HttpError(400, "Invalid shift");
            if (!DAY.test(next.date)) throw new HttpError(400, "Invalid date");
            if (!(next.litres > 0)) throw new HttpError(400, "Invalid litres");

            const type = cash ? "customer" : old.person_type;
            const fat = !cash && type === "supplier" ? next.fat : 0;
            if (type === "supplier" && !(fat > 0)) throw new HttpError(400, "Invalid fat");
            // Keep the rate of the day it was entered, unless the milk or the person changes.
            const samePerson = cash || Number(next.person_id) === old.person_id;
            const rate = samePerson && next.milk_type === old.milk_type ? rec.d.rate : this.rate(next.milk_type, type);
            const amount = type === "supplier" ? next.litres * fat * rate / 10 : next.litres * rate;

            let key, data;
            if (cash) {
                key = `cash|${next.date}|${next.shift}|${next.milk_type}|${old.id.split("|")[4]}`;
                data = { litres: next.litres, rate, amount, c: rec.d.c };
            } else {
                const person = this.live(`${type}|${next.person_id}`);
                if (!person) throw new HttpError(400, "ID not found");
                key = `txn|${type}|${next.person_id}|${next.milk_type}|${next.date}|${next.shift}`;
                if (key !== old.id && this.live(key)) {
                    throw new HttpError(400, `ID ${next.person_id} already has a ${next.milk_type} entry on ${next.date} ${next.shift}`);
                }
                data = { litres: next.litres, fat: fat || 0, amount, rate, g: person.d.g || 0, c: rec.d.c };
            }
            if (preview) return { amount, rate };

            const stamp = (k, d, deleted) => {
                const before = this.records.get(k);
                const out = { k, d, t: Math.max(this.now(), before ? before.t + 1 : 0), r: before ? before.r : 0, dirty: 1 };
                if (deleted) out.x = 1;
                return out;
            };
            const changes = [stamp(key, data)];
            if (key !== old.id) changes.push(stamp(old.id, {}, true));
            await this.storage.save(changes);
            changes.forEach(r => this.records.set(r.k, r));
            this.onLocalChange();
            return { id: key, amount, rate };
        }

        // ---------- EXCEL IMPORT ----------
        // Saves a whole plan from importer.js in one step, and remembers it for Undo.
        async applyImport(plan) {
            const now = this.now();
            const changes = [], undo = [];
            const put = (key, data) => {
                const old = this.records.get(key);
                const rec = { k: key, d: data, t: Math.max(now, old ? old.t + 1 : 0), r: old ? old.r : 0, dirty: 1 };
                changes.push(rec);
                undo.push({ k: key, t: rec.t, before: old && !old.x ? old.d : null, d: data });
            };
            const generation = new Map();
            for (const p of plan.people) {
                const key = `${p.type}|${p.id}`;
                const old = this.records.get(key);
                const data = { name: p.name };
                if (p.type === "customer") {
                    // A rename keeps the balance; a re-used ID starts a new one.
                    data.g = old ? ((old.d && old.d.g) || 0) + (old.x ? 1 : 0) : 0;
                    data.opening = old && !old.x ? old.d.opening || 0 : 0;
                }
                if (p.type === "supplier") generation.set(p.id, 0);
                put(key, data);
            }
            for (const e of plan.entries) {
                if (this.live(e.key)) continue; // added meanwhile, for example by a sync
                const person = this.live(`supplier|${e.id}`);
                const g = generation.has(e.id) ? generation.get(e.id) : (person && person.d.g) || 0;
                put(e.key, { litres: e.litres, fat: e.fat, amount: e.amount, rate: e.rate, g, c: now });
            }
            for (const e of plan.dairy) {
                if (!this.live(e.key)) put(e.key, { litres: e.litres, fat: e.fat, snf: e.snf, amount: e.amount });
            }
            const meta = Object.assign({}, this.meta, { lastImport: undo });
            await this.storage.save(changes, meta);
            changes.forEach(r => this.records.set(r.k, r));
            this.meta = meta;
            this.onLocalChange();
            return changes.length;
        }

        // Takes back the last import, except records somebody has changed since.
        async undoImport() {
            const now = this.now();
            const changes = [];
            for (const u of this.meta.lastImport || []) {
                const rec = this.live(u.k);
                if (!rec || JSON.stringify(sortKeys(rec.d)) !== JSON.stringify(sortKeys(u.d))) continue;
                const back = { k: u.k, d: u.before || (u.k.startsWith("customer|") ? { g: u.d.g || 0 } : {}),
                    t: Math.max(now, rec.t + 1), r: rec.r, dirty: 1 };
                if (!u.before) back.x = 1;
                changes.push(back);
            }
            const meta = Object.assign({}, this.meta, { lastImport: null });
            await this.storage.save(changes, meta);
            changes.forEach(r => this.records.set(r.k, r));
            this.meta = meta;
            this.onLocalChange();
            return changes.length;
        }

        // ---------- LOCAL API ----------
        async handle(method, path, query, body) {
            const p = path.split("/").filter(Boolean).map(decodeURIComponent);
            const route = `${method} ${p[0]}${p.length > 1 ? "/" + (p.length - 1) : ""}`;
            const type = p[0] === "suppliers" ? "supplier" : "customer";
            switch (route) {
                case "GET suppliers":
                case "GET customers": return this.people(type);
                case "POST suppliers":
                case "POST customers": return this.addPerson(type, body);
                case "GET suppliers/1":
                case "GET customers/1": {
                    const person = this.people(type).find(x => String(x.id) === p[1]);
                    if (!person) throw new HttpError(404, "Not found");
                    return person;
                }
                case "DELETE suppliers/1":
                case "DELETE customers/1": return this.deletePerson(type, p[1]);
                case "GET transactions": return this.transactions(query.get("person_type"));
                case "POST transactions": return this.addTransaction(body);
                case "DELETE transactions/1": return this.deleteTransaction(p[1]);
                case "GET cash": return this.cashSales();
                case "POST cash": return this.addCash(body);
                case "POST payments": return this.addPayment(body);
                case "GET dairy": return this.dairyEntries();
                case "POST dairy": return this.addDairy(body);
                case "GET rates":
                    return Object.keys(DEFAULT_RATES).map(k => {
                        const [milk_type, person_type] = k.split("|");
                        return { milk_type, person_type, rate: this.rate(milk_type, person_type) };
                    });
                case "PUT rates/2": return this.updateRate(p[1], p[2], body);
                case "GET reports/1": return this.report(query.get("start"), query.get("end"));
            }
            throw new HttpError(404, "Not found");
        }

        async apiFetch(url, options) {
            await this.ready;
            const o = options || {};
            const u = new URL(url, "http://local");
            let status = 200, result;
            try {
                result = await this.handle(o.method || "GET", u.pathname, u.searchParams, o.body ? JSON.parse(o.body) : null);
            } catch (err) {
                status = err.status || 500;
                result = { detail: err.message || "Could not save on this phone" };
            }
            return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json" } });
        }

        // ---------- GOOGLE DRIVE SERVER ----------
        async call(body, serverUrl) {
            const url = serverUrl || this.meta.serverUrl;
            const abort = new AbortController();
            const timer = setTimeout(() => abort.abort(), 60000);
            let text;
            try {
                // text/plain avoids a CORS preflight, which Apps Script cannot answer.
                const res = await this.fetch(url, {
                    method: "POST", body: JSON.stringify(body), redirect: "follow", signal: abort.signal,
                    headers: { "Content-Type": "text/plain;charset=utf-8" }
                });
                text = await res.text();
            } catch (err) {
                throw new ServerError("offline", "Could not reach Google. Check the internet connection and the connection link.");
            } finally {
                clearTimeout(timer);
            }
            let data;
            try {
                data = JSON.parse(text);
            } catch (err) {
                throw new ServerError("bad_link", "The connection link did not answer correctly. Check the link, and that the script is deployed with access set to \"Anyone\".");
            }
            if (!data.ok) throw new ServerError(data.code, data.error || "Request failed");
            return data;
        }

        requestCode(serverUrl, email) { return this.call({ action: "requestCode", email }, serverUrl); }

        async login(serverUrl, email, code) {
            const res = await this.call({ action: "verifyCode", email, code }, serverUrl);
            await this.saveMeta({ serverUrl, token: res.token, email: res.email, isOwner: res.isOwner });
        }

        admin(action, email) { return this.call({ action, email, token: this.meta.token }); }

        async wipe() {
            const meta = { known: {}, serverUrl: this.meta.serverUrl };
            await this.storage.save([], meta, true);
            this.records.clear();
            this.meta = meta;
        }

        async logout() {
            if (this.syncing) await this.syncing.catch(() => {});
            try { await this.call({ action: "logout", token: this.meta.token }); } catch (err) { /* offline is fine */ }
            await this.wipe();
        }

        // Runs one sync at a time; a request made during a sync runs right after it.
        sync() {
            if (!this.meta.token) return Promise.resolve();
            if (this.syncing) {
                this.syncAgain = true;
                return this.syncing;
            }
            this.syncing = this.runSync().finally(() => { this.syncing = null; });
            return this.syncing;
        }

        async runSync() {
            this.onStatus("syncing");
            let changed = false;
            try {
                do {
                    this.syncAgain = false;
                    changed = (await this.exchange()) || changed;
                } while (this.syncAgain);
                await this.saveMeta({ lastSync: this.now() });
                this.onStatus("ok");
            } catch (err) {
                if (err.code === "removed") await this.wipe();
                if (err.code === "login") await this.saveMeta({ token: null });
                this.onStatus("error", err);
                throw err;
            } finally {
                if (changed) this.onRemoteChange();
            }
        }

        async exchange() {
            let changed = false;
            const rejected = new Map();
            for (;;) {
                const batch = this.dirtyRecords().filter(r => !rejected.has(r.k)).slice(0, PUSH_BATCH);
                const res = await this.call({
                    action: "sync", token: this.meta.token, dataId: this.meta.dataId, known: this.meta.known,
                    push: batch.map(r => ({ k: r.k, d: r.d, t: r.t, x: r.x, b: r.r }))
                });

                if (res.reset) { // a different Drive store: offer everything we have to it
                    const all = [...this.records.values()].map(r => Object.assign({}, r, { r: 0, dirty: 1 }));
                    const meta = Object.assign({}, this.meta, { known: {}, dataId: res.dataId });
                    await this.storage.save(all, meta);
                    all.forEach(r => this.records.set(r.k, r));
                    this.meta = meta;
                    continue;
                }

                const sentTime = new Map(batch.map(r => [r.k, r.t]));
                const updates = new Map();
                const fromServer = (k, rec) => {
                    const clean = { k, d: rec.d, t: rec.t, r: rec.r, by: rec.by };
                    if (rec.x) clean.x = 1;
                    if (rec.p) clean.p = rec.p;
                    return clean;
                };
                res.results.forEach(item => {
                    if (item.s !== "ok") {
                        rejected.set(item.k, item.e);
                        return;
                    }
                    const mine = this.records.get(item.k);
                    if (mine && mine.t !== sentTime.get(item.k)) { // edited again while sending
                        updates.set(item.k, Object.assign({}, mine, { r: item.rec.r }));
                    } else {
                        updates.set(item.k, fromServer(item.k, item.rec));
                        if (item.rec.t !== sentTime.get(item.k)) changed = true;
                    }
                });
                const known = Object.assign({}, this.meta.known);
                Object.keys(res.shards).forEach(name => {
                    const shard = res.shards[name];
                    known[name] = shard.rev;
                    Object.keys(shard.records).forEach(k => {
                        const mine = updates.get(k) || this.records.get(k);
                        if (mine && (mine.dirty || mine.r >= shard.records[k].r)) return;
                        updates.set(k, fromServer(k, shard.records[k]));
                        changed = true;
                    });
                });

                const meta = Object.assign({}, this.meta, {
                    known, dataId: res.dataId, email: res.email, isOwner: res.isOwner
                });
                // An edit made while saving must not be lost: re-check just before and after.
                const list = [...updates.values()];
                const before = new Map(list.map(r => [r.k, this.records.get(r.k)]));
                await this.storage.save(list, meta);
                const redo = [];
                list.forEach(r => {
                    const now = this.records.get(r.k);
                    if (now === before.get(r.k)) {
                        this.records.set(r.k, r);
                    } else {
                        const merged = Object.assign({}, now, { r: r.r });
                        this.records.set(r.k, merged);
                        redo.push(merged);
                    }
                });
                this.meta = Object.assign({}, this.meta, meta);
                if (redo.length) await this.storage.save(redo);

                const waiting = this.dirtyRecords().some(r => !rejected.has(r.k));
                if (!res.more && !waiting) break;
            }
            if (rejected.size) {
                const [key, reason] = rejected.entries().next().value;
                throw new ServerError("bad_record", `${rejected.size} record(s) could not be saved to Drive (${key}: ${reason})`);
            }
            return changed;
        }

        // ---------- BACKUP ----------
        exportBackup() {
            const records = [...this.records.values()].filter(r => !r.x).map(r => ({ k: r.k, d: r.d }));
            return JSON.stringify({ app: "milk-distribution", version: 1, records });
        }

        // Adds what is missing. Never changes or removes anything already present.
        async importBackup(text) {
            let backup;
            try { backup = JSON.parse(text); } catch (err) { backup = null; }
            if (!backup || backup.app !== "milk-distribution" || !Array.isArray(backup.records)) {
                throw new Error("This is not a Milk App backup file");
            }
            const valid = /^(supplier|customer|txn|cash|payment|dairy|rate)\|/;
            const added = [];
            backup.records.forEach(r => {
                if (!r || !valid.test(r.k) || !r.d || this.live(r.k)) return;
                const old = this.records.get(r.k);
                added.push({ k: r.k, d: r.d, t: Math.max(this.now(), old ? old.t + 1 : 0), r: old ? old.r : 0, dirty: 1 });
            });
            await this.storage.save(added);
            added.forEach(r => this.records.set(r.k, r));
            this.onLocalChange();
            return added.length;
        }

        // Records where two phones disagreed in the last 30 days.
        conflicts() {
            const since = this.now() - 30 * 24 * 60 * 60 * 1000;
            return [...this.records.values()].filter(r => r.p && r.t > since).sort((a, b) => b.t - a.t);
        }
    }

    const api = { MilkStore, ServerError, localDay };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else Object.assign(root, api);
})(globalThis);
