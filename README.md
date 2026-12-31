# Milk Distribution System

An Android app for a small dairy. It keeps the daily record of milk collected from suppliers and sold to customers, and works out what each person is owed. I built it around how a local dairy actually runs: two sessions a day (AM and PM), cow and buffalo milk priced differently, and suppliers paid by fat percentage.

The app keeps its own database on the phone, so it works without internet. Changes are copied to the owner's Google Drive when there is a connection, and that is how several phones stay in step. There is no server to rent or look after.

## Screenshots

The numbers and names below are made up.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/dashboard.png" width="180"><br>Home: today at a glance</td>
    <td align="center"><img src="docs/screenshots/dashboard-suppliers.png" width="180"><br>Tap a row for the details</td>
    <td align="center"><img src="docs/screenshots/dashboard-person.png" width="180"><br>One supplier, cow and buffalo split by AM and PM</td>
    <td align="center"><img src="docs/screenshots/dark-theme.png" width="180"><br>Dark theme</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/supplier-entries.png" width="180"><br>Entries with filters</td>
    <td align="center"><img src="docs/screenshots/edit-entry.png" width="180"><br>Correcting an entry</td>
    <td align="center"><img src="docs/screenshots/cash-sale.png" width="180"><br>Cash sale, no customer ID</td>
    <td align="center"><img src="docs/screenshots/daily-check.png" width="180"><br>Daily check</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/import-excel.png" width="180"><br>Import from Excel</td>
    <td align="center"><img src="docs/screenshots/menu.png" width="180"><br>Menu</td>
    <td></td>
    <td></td>
  </tr>
</table>

## What it does

- Supplier entries: litres, fat, milk type and session. The amount is litres x fat x rate / 10.
- Customer entries: litres x rate. Cash buyers without an ID have their own entry type.
- Dairy entries, customer payments, and a running balance for each customer.
- Entries can be corrected or deleted. Editing shows what changes (for example 14 L to 1.4 L) and asks before saving. A warning appears when the litres are far from a person's usual amount, which catches a missing decimal point.
- The home dashboard totals suppliers, customers and dairy for today, the current fortnight (1st to 15th, 16th to month end), the month or any dates. Each total opens down to the person and then to every entry, and can be filtered by AM or PM and by cow or buffalo.
- A daily check compares what was collected with what was sold and sent to the dairy. After allowing about 100 ml per supplier entry for the fat test sample, a margin that is too high or too low points to a forgotten or mistyped entry. It also lists regular suppliers who have not been entered yet.
- Reports for any date range, exported as CSV.
- Suppliers, customers and a whole month of entries can be imported from Excel, with a preview and an undo. Sample files are in `templates/`.
- Light and dark themes, following the phone. Layouts hold up with the phone's text size set to large.
- Login is a one-time code sent to the person's Gmail. The owner adds and removes people from inside the app.
- Backup to a file, and restore of anything missing.

## How it works

```text
phone (Android app)                          owner's Google account
  screens + database on the phone  <--->  Apps Script  <--->  Google Drive folder
  syncs when the app opens, after a save,   (login codes,       (the data files)
  every 5 minutes while open, and about     one writer at a
  every 5 hours in the background           time)
```

Each record has a name built from what it is (for example the supplier, milk type, date and session of an entry), so two phones adding different entries never clash. If two phones change the same entry before syncing, the later change is kept and both versions are shown in the app so someone can check. Customer balances are always calculated from the entries and payments rather than stored, so they cannot drift apart between phones.

## Project layout

```text
frontend/        The screens and the logic, plain HTML, CSS and JavaScript
  store.js         database on the phone, business rules, sync
  account.js       login, sync status, the Sync & Users page
  summary.js       totals for the dashboard and the daily check
  dashboard.js     home dashboard and daily check screens
  entries.js       entry lists, edit and delete
  xlsx.js          reads .xlsx files without a library
  importer.js      works out what an Excel import would change
  importpage.js    the import screen
  shell.js         menu, navigation, theme, Back button
android/         Android project that wraps the screens in a WebView
drive-backend/   Google Apps Script that stores the data in Drive
templates/       Sample Excel files for importing suppliers and customers
tests/           Sync, login, totals, editing and import tests
tools/           Builds the personalised script, exports from the old server
docs/            Screenshots
```

`backend/`, `scripts/`, `render.yaml` and the web-only files in `frontend/` (`pwa/`, `storage/`, `config.js`, `build-config.js`) belong to the first version of this project, a FastAPI server with a Postgres database. The app no longer uses them. They are still here because `tools/export_from_old_server.py` reads from that server.

## The FastAPI backend

The first version of this project was a normal web app: a FastAPI service with SQLAlchemy models and a Postgres database, deployed on Render with the frontend on Cloudflare Pages. That code is still in `backend/` and still runs.

- Routers for suppliers, customers, transactions, dairy sends, payments, rates and fortnight reports, with Pydantic schemas for validation.
- A service layer (`backend/app/services/`) that holds the pricing and report logic, so the routers stay thin.
- Rates are stored per milk type and person type and can be changed through the API.
- `scripts/init_db.py` and `scripts/init_rates.py` create the tables and the default rates.

To run it locally:

```text
pip install -r backend/requirements.txt
python scripts/init_db.py
python scripts/init_rates.py
cd backend
uvicorn app.main:app --reload
```

It uses a local SQLite file unless `DATABASE_URL` is set, so Postgres is optional. Then open http://localhost:8000/docs for the interactive API docs. I moved the app to Google Drive because a free hosted server sleeps when idle and the free database expires, which is a poor fit for something people open every morning and evening.

## Setting it up

Installing on phones and connecting Google Drive is covered step by step in [ANDROID_SETUP_GUIDE.md](ANDROID_SETUP_GUIDE.md).

## Building

You need JDK 17, the Android SDK (platform 34 and build-tools 34), and Python 3 and Node 22 for the script and the tests.

1. Create `drive-backend/people.json` from `drive-backend/people.example.json`, with the owner's Gmail and anyone else who may log in. It is not committed.
2. Run `python tools/make_drive_script.py`. It writes `drive-backend/PASTE_INTO_GOOGLE.gs`, which you paste into a new project at script.google.com.
3. Put the SDK location in `android/local.properties` (`sdk.dir=...`).
4. Make a signing key and keep it safe. Phones refuse an update that is signed with a different key.

   ```text
   keytool -genkeypair -keystore android/keystore/milk-app.jks -alias milk-app -keyalg RSA -keysize 2048 -validity 10000
   ```

   Then create `android/keystore/keystore.properties` containing `password=` followed by the password you chose.
5. In `android/`, run `gradlew assembleRelease`. The APK is `android/app/build/outputs/apk/release/app-release.apk`. Raise `versionCode` in `app/build.gradle` for every build you hand out.

## Tests

```text
node --test tests
```

The tests run the real Apps Script code against a simulated Google, with several phones syncing over bad connections. `tests/parity.test.js` compares the phone's calculations with the original server and only runs when `OLD_API` points at one.

## Things to know

- The APK is installed directly, not from the Play Store. Google is adding extra steps for apps from outside the Play Store during 2027, which the setup guide explains.
- The Apps Script runs under the owner's Google account and the data lives in the owner's Drive. If that account is lost, so is the data, so use the backup button now and then.
