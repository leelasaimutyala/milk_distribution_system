/**
 * Milk Distribution - Google Drive backend (Google Apps Script).
 *
 * Runs inside the OWNER's Google account and is the only thing that touches the
 * data files in Drive. Phones talk to it over HTTPS after logging in with a
 * one-time code sent to their Gmail.
 *
 * Do not paste this file directly: run tools/make_drive_script.py, which fills in
 * the owner and starting members and writes drive-backend/PASTE_INTO_GOOGLE.gs.
 */
var OWNER_EMAIL = '__OWNER_EMAIL__';
var INITIAL_MEMBERS = ['__INITIAL_MEMBERS__'];

var FOLDER_NAME = 'Milk App Data';
var CODE_VALID_MS = 10 * 60 * 1000;
var CODE_MAX_TRIES = 5;
var CODE_RESEND_MS = 45 * 1000;
var CODE_MAX_PER_HOUR = 6;
var SESSION_IDLE_MS = 180 * 24 * 60 * 60 * 1000;
var DAY_MS = 24 * 60 * 60 * 1000;
var MAX_PUSH = 500;
var MAX_SHARDS_PER_PULL = 6;

/** Run this once from the editor. It asks for permission and creates the folder. */
function setup() {
  ensureSetup_();
  MailApp.getRemainingDailyQuota();
  Logger.log('Setup complete. Owner: ' + OWNER_EMAIL + '. Members: ' + memberList_().join(', '));
}

function doGet() {
  return json_({ ok: true, app: 'milk-distribution', version: 2 });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_(fail_('bad_request', 'Invalid request'));
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    return json_(fail_('busy', 'The server is busy. Please try again.'));
  }
  try {
    ensureSetup_();
    return json_(route_(req || {}));
  } catch (err) {
    if (err && err.milk) return json_(fail_(err.code, err.message));
    console.error(err && err.stack ? err.stack : err);
    return json_(fail_('server', 'Drive storage error: ' + (err && err.message ? err.message : err)));
  } finally {
    lock.releaseLock();
  }
}

function route_(req) {
  if (req.action === 'requestCode') return requestCode_(req);
  if (req.action === 'verifyCode') return verifyCode_(req);

  var session = requireSession_(req.token);
  switch (req.action) {
    case 'sync': return sync_(session.email, req);
    case 'logout':
      props_().deleteProperty(session.key);
      return { ok: true };
    case 'listMembers':
      requireOwner_(session);
      return { ok: true, owner: OWNER_EMAIL, members: memberList_() };
    case 'addMember': return addMember_(session, req);
    case 'removeMember': return removeMember_(session, req);
  }
  throw error_('bad_request', 'Unknown action');
}

// ---------- helpers ----------
function props_() { return PropertiesService.getScriptProperties(); }

function json_(body) {
  return ContentService.createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) { return { ok: false, code: code, error: message }; }

function error_(code, message) {
  var err = new Error(message);
  err.milk = true;
  err.code = code;
  return err;
}

function readProp_(key) {
  var raw = props_().getProperty(key);
  return raw ? JSON.parse(raw) : null;
}

function writeProp_(key, value) { props_().setProperty(key, JSON.stringify(value)); }

function hash_(text) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

function cleanEmail_(value) {
  var email = String(value || '').trim().toLowerCase();
  if (email.length > 100 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) {
    throw error_('bad_email', 'Please enter a valid email address');
  }
  return email;
}

function ensureSetup_() {
  var p = props_();
  if (p.getProperty('ready')) return;
  if (!p.getProperty('folderId')) {
    p.setProperty('folderId', DriveApp.createFolder(FOLDER_NAME).getId());
  }
  INITIAL_MEMBERS.forEach(function (m) { writeProp_('member_' + cleanEmail_(m), { added: Date.now() }); });
  p.setProperty('dataId', Utilities.getUuid());
  p.setProperty('ready', '1');
}

// ---------- people who may log in ----------
function isAllowed_(email) {
  return email === OWNER_EMAIL || !!props_().getProperty('member_' + email);
}

function memberList_() {
  return Object.keys(props_().getProperties())
    .filter(function (k) { return k.indexOf('member_') === 0; })
    .map(function (k) { return k.slice(7); })
    .sort();
}

function requireOwner_(session) {
  if (session.email !== OWNER_EMAIL) throw error_('forbidden', 'Only the owner can manage people');
}

function addMember_(session, req) {
  requireOwner_(session);
  var email = cleanEmail_(req.email);
  if (isAllowed_(email)) throw error_('exists', email + ' already has access');
  if (memberList_().length >= 50) throw error_('limit', 'At most 50 people can be added');
  writeProp_('member_' + email, { added: Date.now() });
  return { ok: true, owner: OWNER_EMAIL, members: memberList_() };
}

function removeMember_(session, req) {
  requireOwner_(session);
  var email = cleanEmail_(req.email);
  if (email === OWNER_EMAIL) throw error_('forbidden', 'The owner cannot be removed');
  // Sessions are left in place: they stop working because the email is no longer
  // allowed, and the phone is told "removed" so it can erase its local copy.
  props_().deleteProperty('member_' + email);
  props_().deleteProperty('code_' + email);
  return { ok: true, owner: OWNER_EMAIL, members: memberList_() };
}

// ---------- login ----------
function requestCode_(req) {
  var email = cleanEmail_(req.email);
  if (!isAllowed_(email)) {
    throw error_('not_allowed', 'This email does not have access. Ask the owner to add it.');
  }
  var now = Date.now();
  var prev = readProp_('code_' + email);
  if (prev && now - prev.sent < CODE_RESEND_MS) {
    throw error_('slow_down', 'A code was just sent. Wait a minute before asking for another.');
  }
  var sameHour = prev && now - prev.hourStart < 60 * 60 * 1000;
  var count = sameHour ? prev.count + 1 : 1;
  if (count > CODE_MAX_PER_HOUR) {
    throw error_('slow_down', 'Too many codes requested. Try again in an hour.');
  }

  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid(), Utilities.Charset.UTF_8);
  var number = 0;
  for (var i = 0; i < 6; i++) number = number * 256 + (digest[i] & 255);
  var code = ('000000' + (number % 1000000)).slice(-6);

  MailApp.sendEmail(email, 'Milk App login code: ' + code,
    'Your Milk Distribution App login code is ' + code + '.\n\n' +
    'It works for 10 minutes. If you did not try to log in, ignore this email.');
  writeProp_('code_' + email, {
    hash: hash_(email + ':' + code), exp: now + CODE_VALID_MS, tries: 0,
    sent: now, count: count, hourStart: sameHour ? prev.hourStart : now
  });
  return { ok: true };
}

function verifyCode_(req) {
  var email = cleanEmail_(req.email);
  var now = Date.now();
  var saved = readProp_('code_' + email);
  if (!isAllowed_(email) || !saved || !saved.hash || now > saved.exp) {
    throw error_('bad_code', 'That code has expired. Please request a new one.');
  }
  if (saved.tries >= CODE_MAX_TRIES) {
    throw error_('bad_code', 'Too many wrong attempts. Please request a new code.');
  }
  if (hash_(email + ':' + String(req.code || '').trim()) !== saved.hash) {
    saved.tries++;
    writeProp_('code_' + email, saved);
    throw error_('bad_code', 'Wrong code. Please check and try again.');
  }
  saved.hash = ''; // single use; the counters stay for rate limiting
  writeProp_('code_' + email, saved);

  dropOldSessions_(now);
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  writeProp_('session_' + hash_(token), { email: email, used: now });
  return { ok: true, token: token, email: email, isOwner: email === OWNER_EMAIL };
}

function dropOldSessions_(now) {
  var all = props_().getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('session_') === 0 && now - JSON.parse(all[k]).used > SESSION_IDLE_MS) {
      props_().deleteProperty(k);
    }
  });
}

function requireSession_(token) {
  var key = 'session_' + hash_(String(token || ''));
  var session = token ? readProp_(key) : null;
  var now = Date.now();
  if (!session || now - session.used > SESSION_IDLE_MS) {
    throw error_('login', 'Please log in again');
  }
  if (!isAllowed_(session.email)) {
    props_().deleteProperty(key);
    throw error_('removed', 'Your access was removed by the owner');
  }
  if (now - session.used > DAY_MS) {
    session.used = now;
    writeProp_(key, session);
  }
  return { key: key, email: session.email };
}

// ---------- data files ----------
// Records are split over several files: "core" (people, rates, payments) and one
// file per month of milk entries, so a sync only rewrites the files it changes.
// Script property shard_<name> = {id: Drive file id, rev: latest revision}.
function shardIndex_() {
  var all = props_().getProperties();
  var index = {};
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('shard_') === 0) index[k.slice(6)] = JSON.parse(all[k]);
  });
  return index;
}

function loadShard_(name, index) {
  if (!index[name]) return { rev: 0, records: {} };
  // If the file was deleted this throws, rather than silently starting empty.
  var text = DriveApp.getFileById(index[name].id).getBlob().getDataAsString('UTF-8');
  return JSON.parse(text);
}

function saveShard_(name, shard, index) {
  var text = JSON.stringify(shard);
  if (index[name]) {
    DriveApp.getFileById(index[name].id).setContent(text);
    index[name].rev = shard.rev;
  } else {
    var folder = DriveApp.getFolderById(props_().getProperty('folderId'));
    var file = folder.createFile('milk-data-' + name + '.json', text, 'application/json');
    index[name] = { id: file.getId(), rev: shard.rev };
  }
  writeProp_('shard_' + name, index[name]);
}

// ---------- validation ----------
function num_(value, allowZero) {
  if (typeof value !== 'number' || !isFinite(value) || value < 0 || (!allowZero && value === 0) || value > 1e9) {
    throw error_('bad_record', 'Invalid number');
  }
  return value;
}

function name_(value) {
  var text = String(value || '').trim();
  if (!text || text.length > 100) throw error_('bad_record', 'Invalid name');
  return text;
}

function day_(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) throw error_('bad_record', 'Invalid date');
  return value;
}

/** Returns {shard, data}: the file a record belongs to, and its cleaned contents. */
function checkRecord_(key, d, deleted) {
  var p = String(key).split('|');
  var id = /^[1-9]\d{0,11}$/;
  var milk = /^(cow|buffalo)$/;
  var person = /^(supplier|customer)$/;
  var shift = /^(AM|PM)$/;
  var created = d && typeof d.c === 'number' ? d.c : 0;
  var shard = 'core';
  var data = null;
  d = d || {};

  if (person.test(p[0]) && p.length === 2 && id.test(p[1])) {
    data = deleted ? {} : { name: name_(d.name) };
    if (p[0] === 'customer') {
      data.g = Math.floor(num_(d.g || 0, true));
      if (!deleted) data.opening = typeof d.opening === 'number' && isFinite(d.opening) ? d.opening : 0;
    }
  } else if (p[0] === 'rate' && p.length === 3 && milk.test(p[1]) && person.test(p[2]) && !deleted) {
    data = { rate: num_(d.rate) };
  } else if (p[0] === 'payment' && p.length === 2 && /^[a-z0-9-]{8,60}$/.test(p[1]) && !deleted) {
    if (!id.test(String(d.customer_id))) throw error_('bad_record', 'Invalid customer');
    data = { customer_id: d.customer_id, amount: num_(d.amount), date: day_(d.date), g: Math.floor(num_(d.g || 0, true)), c: created };
  } else if (p[0] === 'dairy' && p.length === 3 && shift.test(p[2])) {
    shard = day_(p[1]).slice(0, 7);
    data = deleted ? {} : { litres: num_(d.litres), fat: num_(d.fat), snf: num_(d.snf), amount: num_(d.amount) };
  } else if (p[0] === 'cash' && p.length === 5 && shift.test(p[2]) && milk.test(p[3]) && /^[a-z0-9-]{8,60}$/.test(p[4])) {
    shard = day_(p[1]).slice(0, 7);
    data = deleted ? {} : { litres: num_(d.litres), amount: num_(d.amount, true), rate: num_(d.rate), c: created };
  } else if (p[0] === 'txn' && p.length === 6 && person.test(p[1]) && id.test(p[2]) && milk.test(p[3]) && shift.test(p[5])) {
    shard = day_(p[4]).slice(0, 7);
    data = deleted ? {} : {
      litres: num_(d.litres), fat: num_(d.fat || 0, true), amount: num_(d.amount, true),
      rate: num_(d.rate), g: Math.floor(num_(d.g || 0, true)), c: created
    };
  }
  if (!data) throw error_('bad_record', 'Invalid record');
  return { shard: shard, data: data };
}

function sameContent_(a, b) {
  function strip(rec) {
    var copy = {};
    Object.keys(rec.d || {}).sort().forEach(function (k) { if (k !== 'c') copy[k] = rec.d[k]; });
    return JSON.stringify([copy, rec.x ? 1 : 0]);
  }
  return strip(a) === strip(b);
}

// ---------- sync ----------
/**
 * Request:  push  = [{k: key, d: data, t: edited time, x: deleted, b: revision the edit was based on}]
 *           known = {shard: latest revision this phone has}
 * Response: results (one per pushed record) and changed records, per shard.
 *
 * A normal edit (made on top of the latest version) always wins. If two phones
 * changed the same record without seeing each other, the later edit wins and the
 * replaced version is kept in "p" so the app can show both people what happened.
 */
function sync_(email, req) {
  var now = Date.now();
  var push = Array.isArray(req.push) ? req.push : [];
  var known = req.known || {};
  if (push.length > MAX_PUSH) throw error_('bad_request', 'Too many records at once');

  var dataId = props_().getProperty('dataId');
  if (req.dataId && req.dataId !== dataId) return { ok: true, reset: true, dataId: dataId };

  var index = shardIndex_();
  var loaded = {};
  var results = [];
  var groups = {};

  push.forEach(function (item) {
    try {
      var checked = checkRecord_(item.k, item.d, !!item.x);
      (groups[checked.shard] = groups[checked.shard] || []).push({ item: item, data: checked.data });
    } catch (err) {
      if (!err.milk) throw err;
      results.push({ k: item && item.k, s: 'bad', e: err.message });
    }
  });

  Object.keys(groups).forEach(function (name) {
    var shard = loadShard_(name, index);
    var staleIndex = index[name] && index[name].rev !== shard.rev;
    var nextRev = shard.rev + 1;
    var changed = false;

    groups[name].forEach(function (entry) {
      var item = entry.item;
      var old = shard.records[item.k];
      var rec = { d: entry.data, t: Math.min(Number(item.t) || now, now), by: email, r: nextRev };
      if (item.x) rec.x = 1;

      var isRetry = old && old.t === rec.t && old.by === email;
      var isPayment = item.k.indexOf('payment|') === 0;
      if (old && (isRetry || isPayment || sameContent_(old, rec))) {
        results.push({ k: item.k, s: 'ok', rec: old });
        return;
      }
      if (old && old.r > (Number(item.b) || 0)) { // changed on another phone meanwhile
        if (rec.t >= old.t) {
          rec.p = { d: old.d, by: old.by };
          if (old.x) rec.p.x = 1;
        } else {
          var lost = { d: rec.d, by: email };
          if (rec.x) lost.x = 1;
          rec = { d: old.d, t: old.t, by: old.by, r: nextRev, p: lost };
          if (old.x) rec.x = 1;
        }
      }
      shard.records[item.k] = rec;
      changed = true;
      results.push({ k: item.k, s: 'ok', rec: rec });
    });

    if (changed) {
      shard.rev = nextRev;
      saveShard_(name, shard, index);
    } else if (staleIndex) { // an earlier save was interrupted after writing the file
      index[name].rev = shard.rev;
      writeProp_('shard_' + name, index[name]);
    }
    loaded[name] = shard;
  });

  var shards = {};
  var sent = 0;
  var more = false;
  // "core" first, then newest months, so a new phone is useful quickly.
  Object.keys(index).sort().reverse().forEach(function (name) {
    var from = Number(known[name]) || 0;
    if (index[name].rev <= from) return;
    if (sent >= MAX_SHARDS_PER_PULL) { more = true; return; }
    sent++;
    var shard = loaded[name] || loadShard_(name, index);
    var records = {};
    Object.keys(shard.records).forEach(function (k) {
      if (shard.records[k].r > from) records[k] = shard.records[k];
    });
    shards[name] = { rev: shard.rev, records: records };
  });

  return {
    ok: true, dataId: dataId, results: results, shards: shards, more: more,
    email: email, isOwner: email === OWNER_EMAIL
  };
}
