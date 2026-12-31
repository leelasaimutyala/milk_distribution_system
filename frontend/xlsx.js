// Reads the first sheet of an .xlsx file, on the phone, without any library.
// An .xlsx file is a zip of XML files.
(function (root) {
    "use strict";

    const MAX_UNZIPPED = 30 * 1024 * 1024;

    async function unzip(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let end = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
            if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
        }
        if (end < 0) throw new Error("This is not an .xlsx file. In Excel use Save As > Excel Workbook (.xlsx).");

        const files = new Map();
        let at = view.getUint32(end + 16, true);
        for (let n = view.getUint16(end + 10, true); n > 0; n--) {
            const method = view.getUint16(at + 10, true);
            const size = view.getUint32(at + 20, true);
            const unzipped = view.getUint32(at + 24, true);
            const nameLength = view.getUint16(at + 28, true);
            const local = view.getUint32(at + 42, true);
            const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            files.set(name, { method, unzipped, data: bytes.subarray(start, start + size) });
            at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
        }
        return files;
    }

    async function textOf(files, name) {
        const file = files.get(name);
        if (!file) return "";
        if (file.unzipped > MAX_UNZIPPED) throw new Error("This Excel file is too large");
        if (file.method === 0) return new TextDecoder().decode(file.data);
        const stream = new Blob([file.data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return new Response(stream).text();
    }

    const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) =>
        e[0] === "#" ? String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? all);
    const attr = (tag, name) => (tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)) || [])[1];
    // Every <name ...>body</name> or <name .../>, with or without a namespace prefix.
    const elements = (xml, name) => [...xml.matchAll(new RegExp(
        `<(?:\\w+:)?${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g"))]
        .map(m => ({ tag: m[1] || "", body: m[2] || "" }));
    const textRuns = xml => elements(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t")
        .map(t => decode(t.body)).join("");

    const columnNumber = letters => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

    // Returns rows: Map(row number -> Map(column number -> {value, formula})). A = column 1.
    async function readSheet(buffer) {
        const files = await unzip(new Uint8Array(buffer));
        const strings = elements(await textOf(files, "xl/sharedStrings.xml"), "si").map(si => textRuns(si.body));

        const sheets = elements(await textOf(files, "xl/workbook.xml"), "sheet");
        const id = sheets.length && attr(sheets[0].tag, "r:id");
        const rel = elements(await textOf(files, "xl/_rels/workbook.xml.rels"), "Relationship")
            .find(r => attr(r.tag, "Id") === id);
        let path = rel ? attr(rel.tag, "Target") : "worksheets/sheet1.xml";
        path = path.startsWith("/") ? path.slice(1) : "xl/" + path;

        const xml = await textOf(files, path);
        if (!xml) throw new Error("No sheet was found in this Excel file");

        const rows = new Map();
        for (const c of elements(xml, "c")) {
            const ref = (attr(c.tag, "r") || "").match(/^([A-Z]+)(\d+)$/);
            if (!ref) continue;
            const type = attr(c.tag, "t");
            const raw = elements(c.body, "v")[0];
            const formula = elements(c.body, "f")[0];
            let value = null;
            if (type === "inlineStr") value = textRuns(c.body);
            else if (raw && type === "s") value = strings[Number(raw.body)];
            else if (raw && (type === "str" || type === "e")) value = decode(raw.body);
            else if (raw && raw.body !== "") value = Number(raw.body);
            if (value === null && !formula) continue;
            const row = Number(ref[2]);
            if (!rows.has(row)) rows.set(row, new Map());
            rows.get(row).set(columnNumber(ref[1]), { value, formula: formula ? decode(formula.body) : "" });
        }
        return rows;
    }

    const api = { readSheet };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Xlsx = api;
})(globalThis);
