// Runs drive-backend/Code.gs against simulated Google services.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

function createGoogle(options) {
    const o = options || {};
    const google = { props: {}, files: {}, mails: [], offset: 0, failNextProperty: null };
    const properties = {
        getProperty: k => (k in google.props ? google.props[k] : null),
        setProperty: (k, v) => {
            if (google.failNextProperty && k.startsWith(google.failNextProperty)) {
                google.failNextProperty = null;
                throw new Error("simulated Google failure");
            }
            if (String(v).length > 9000) throw new Error("property too large");
            google.props[k] = String(v);
        },
        deleteProperty: k => { delete google.props[k]; },
        getProperties: () => Object.assign({}, google.props)
    };
    const file = id => {
        if (!(id in google.files)) throw new Error("No item with the given ID could be found");
        return {
            getId: () => id,
            setContent: text => { google.files[id].text = text; },
            getBlob: () => ({ getDataAsString: () => google.files[id].text })
        };
    };
    class FakeDate extends Date {
        static now() { return Date.now() + google.offset; }
    }
    const sandbox = {
        console: { error() {}, log() {} }, Date: FakeDate, Logger: { log() {} },
        PropertiesService: { getScriptProperties: () => properties },
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
        MailApp: { sendEmail: (to, subject, body) => google.mails.push({ to, subject, body }), getRemainingDailyQuota: () => 100 },
        ContentService: {
            MimeType: { JSON: "json" },
            createTextOutput: text => ({ text, setMimeType() { return this; } })
        },
        DriveApp: {
            createFolder: () => ({ getId: () => "folder" }),
            getFolderById: () => ({
                createFile: (name, text) => {
                    const id = crypto.randomUUID();
                    google.files[id] = { name, text };
                    return file(id);
                }
            }),
            getFileById: file
        },
        Utilities: {
            DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
            getUuid: () => crypto.randomUUID(),
            computeDigest: (a, text) => [...new Int8Array(crypto.createHash("sha256").update(text, "utf8").digest())],
            base64EncodeWebSafe: bytes => Buffer.from(Uint8Array.from(bytes.map(b => b & 255))).toString("base64url")
        }
    };
    const code = fs.readFileSync(path.join(__dirname, "..", "drive-backend", "Code.gs"), "utf8")
        .replace("'__OWNER_EMAIL__'", JSON.stringify(o.owner || "owner@gmail.com"))
        .replace("['__INITIAL_MEMBERS__']", JSON.stringify(o.members || ["son@gmail.com"]));
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox);
    google.post = body => sandbox.doPost({ postData: { contents: body } }).text;
    google.setup = () => sandbox.setup();
    google.lastCode = email => google.mails.filter(m => m.to === email).pop().subject.match(/\d{6}/)[0];
    return google;
}

class MemoryStorage {
    constructor() { this.records = new Map(); this.meta = {}; }
    async load() { return { records: [...this.records.values()].map(r => ({ ...r })), meta: structuredClone(this.meta) }; }
    async save(records, meta, clearFirst) {
        await new Promise(r => setImmediate(r));
        if (clearFirst) this.records.clear();
        records.forEach(r => this.records.set(r.k, structuredClone(r)));
        if (meta) this.meta = structuredClone(meta);
    }
}

module.exports = { createGoogle, MemoryStorage };
