// Totals for the dashboard and the daily check. No screen code here, so it can be tested.
(function (root) {
    "use strict";

    const SAMPLE_LITRES = 0.1; // one sample is kept from every supplier entry, for the fat test
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    const pad = n => String(n).padStart(2, "0");
    const day = (y, m, d) => { // m and d may run over; Date rolls them into the right month
        const x = new Date(Date.UTC(y, m, d));
        return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
    };
    const split = iso => iso.split("-").map(Number);
    const dayLabel = iso => { const [, m, d] = split(iso); return `${d} ${MONTHS[m - 1]}`; };

    // offset 0 is the current day / fortnight / month, -1 the one before, and so on.
    // A fortnight is the 1st to 15th, or the 16th to the end of the month.
    function periodRange(kind, offset, today) {
        const [y, m, d] = split(today);
        let start, end;
        if (kind === "day") {
            start = end = day(y, m - 1, d + offset);
        } else if (kind === "month") {
            start = day(y, m - 1 + offset, 1);
            end = day(y, m + offset, 0);
        } else {
            const index = (y * 12 + m - 1) * 2 + (d > 15 ? 1 : 0) + offset;
            const months = Math.floor(index / 2), year = Math.floor(months / 12), month = months % 12;
            const second = index % 2 === 1;
            start = day(year, month, second ? 16 : 1);
            end = second ? day(year, month + 1, 0) : day(year, month, 15);
        }
        return { start, end: end > today ? today : end };
    }

    const sum = (list, field) => list.reduce((total, x) => total + (x[field] || 0), 0);
    const totals = list => ({ litres: sum(list, "litres"), amount: sum(list, "amount"), count: list.length });
    const within = (list, start, end, shift) =>
        list.filter(x => x.date >= start && x.date <= end && (!shift || x.shift === shift));
    const byShift = list => ({
        AM: totals(list.filter(x => x.shift === "AM")),
        PM: totals(list.filter(x => x.shift === "PM")),
        all: totals(list)
    });

    // Totals for one AM or PM line: fat is the average over the litres, and the rate
    // is a range when it changed during the period.
    function line(list) {
        const t = totals(list);
        const rates = list.map(e => e.rate);
        return Object.assign(t, {
            fat: t.litres ? list.reduce((n, e) => n + e.litres * (e.fat || 0), 0) / t.litres : 0,
            low: list.length ? Math.min(...rates) : 0,
            high: list.length ? Math.max(...rates) : 0
        });
    }

    // Cow and buffalo apart, each split into AM and PM.
    function byMilk(entries) {
        return ["cow", "buffalo"].map(milk => {
            const list = entries.filter(e => e.milk_type === milk);
            return { milk, AM: line(list.filter(e => e.shift === "AM")), PM: line(list.filter(e => e.shift === "PM")), all: line(list) };
        }).filter(m => m.all.count);
    }

    // data = { supplier: [...], customer: [...], cash: [...], dairy: [...] }
    function overview(data, start, end) {
        return {
            supplier: byShift(within(data.supplier, start, end)),
            customer: byShift(within(data.customer.concat(data.cash), start, end)),
            dairy: byShift(within(data.dairy, start, end))
        };
    }

    const newestFirst = (a, b) => b.date.localeCompare(a.date) || b.shift.localeCompare(a.shift) ||
        String(b.milk_type).localeCompare(String(a.milk_type));

    // One group per person (and one for all cash sales), each with its entries.
    function groupByPerson(entries, people) {
        const names = new Map(people.map(p => [p.id, p.name]));
        const groups = new Map();
        for (const e of entries) {
            const cash = e.person_id === undefined;
            const id = cash ? "cash" : e.person_id;
            if (!groups.has(id)) {
                groups.set(id, { id, name: cash ? "Cash sales" : names.get(id) || "(removed)", entries: [] });
            }
            groups.get(id).entries.push(e);
        }
        return [...groups.values()]
            .map(g => Object.assign(g, totals(g.entries), { entries: g.entries.sort(newestFirst) }))
            .sort((a, b) => (a.id === "cash") - (b.id === "cash") || a.id - b.id);
    }

    // Suppliers who usually come in this shift but have no entry on this date.
    function missingSuppliers(entries, suppliers, date, shift) {
        const inShift = entries.filter(e => e.shift === shift);
        const recent = [...new Set(inShift.filter(e => e.date < date).map(e => e.date))].sort().slice(-7);
        const needed = Math.max(3, Math.ceil(recent.length / 2));
        const present = new Set(inShift.filter(e => e.date === date).map(e => e.person_id));
        return suppliers.filter(s => !present.has(s.id) &&
            new Set(inShift.filter(e => e.person_id === s.id && recent.includes(e.date)).map(e => e.date)).size >= needed);
    }

    // Milk that went out (customers and dairy) should be a little more than the
    // recorded collection, by about one sample for every supplier entry.
    function dailyCheck(data, date, shift) {
        const collected = totals(within(data.supplier, date, date, shift));
        const regular = totals(within(data.customer, date, date, shift));
        const cash = totals(within(data.cash, date, date, shift));
        const dairy = totals(within(data.dairy, date, date, shift));
        const margin = regular.litres + cash.litres + dairy.litres - collected.litres;
        const expected = collected.count * SAMPLE_LITRES;
        const allowed = Math.max(0.5, expected * 0.4); // samples and rounding are not exact
        let status;
        if (!collected.count && !regular.count && !cash.count && !dairy.count) status = "empty";
        else if (!dairy.count) status = "waiting";
        else if (margin > expected + allowed + 1e-9) status = "high";
        else if (margin < expected - allowed - 1e-9) status = "low";
        else status = "ok";
        return { collected, regular, cash, dairy, margin, expected, allowed, status };
    }

    // Average of the person's last 10 entries for this milk. 0 until there are 3.
    function usualLitres(entries, personId, milk) {
        const last = entries.filter(e => e.person_id === personId && e.milk_type === milk)
            .sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created).slice(0, 10);
        return last.length < 3 ? 0 : sum(last, "litres") / last.length;
    }

    const isUnusual = (litres, usual) => usual > 0 && (litres > usual * 2 || litres < usual / 2);

    const api = {
        SAMPLE_LITRES, periodRange, dayLabel, totals, within, byShift, overview, byMilk,
        groupByPerson, missingSuppliers, dailyCheck, usualLitres, isUnusual
    };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Summary = api;
})(globalThis);
