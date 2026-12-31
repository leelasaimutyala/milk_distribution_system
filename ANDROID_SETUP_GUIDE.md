# Milk App: setup and installation guide

There are three parts:

1. **Connect Google Drive.** Done once, on a computer, by the owner. About 10 minutes.
2. **Install the app.** Done on every phone. About 3 minutes.
3. **Log in.** Done once on every phone.

## Updating from 1.0 or 1.1 to 1.3

Do these in order. Versions from 1.2 have cash sales, which the old Google script cannot store.

1. On every phone, open the app and wait for the green **All saved to Google Drive** bar.
2. **Update the script** (owner, on a computer). At <https://script.google.com> open **Milk App**, delete everything in the
   editor, paste the new `drive-backend/PASTE_INTO_GOOGLE.gs` and click **Save**.
3. Click **Deploy > Manage deployments**, then the pencil. Under **Version** choose **New version** and click **Deploy**.
   The connection link stays the same. Do **not** use "New deployment".
4. Open the connection link in a browser. It must say `"version":2`.
5. Install `release/MilkApp-1.3.apk` **over** the old app on **every** phone. Do not uninstall first.

A phone left on the old version does not show cash sales, so its totals are too low.

---

You need two files from the project folder:

| File | What it is |
|---|---|
| `release/MilkApp-1.3.apk` | The Android app (Android 8 or newer) |
| `drive-backend/PASTE_INTO_GOOGLE.gs` | The script that keeps the data in the owner's Google Drive |

---

## Part 1: Connect Google Drive (owner, once)

Use a computer, signed in to Google with the **owner's** Gmail, the address in `drive-backend/people.json`.
If several Google accounts are signed in, use a private/incognito window with only the owner's account.

### Create the script

1. Open <https://script.google.com> and click **New project**.
2. Delete everything in the editor.
3. Open `drive-backend/PASTE_INTO_GOOGLE.gs` in Notepad, select all, copy, and paste it into the editor.
4. Click **Untitled project** at the top and name it `Milk App`.
5. Click the **Save** icon.

### Give it permission

6. In the toolbar, choose **setup** in the function list and click **Run**.
7. Click **Review permissions** and choose the owner's account.
8. Google shows **"Google hasn't verified this app"**. This is expected, because it is your own private script.
   Click **Advanced**, then **Go to Milk App (unsafe)**.
9. Tick every permission shown and click **Allow**. It needs Drive to store the data and email to send login codes.
10. The log at the bottom should say **Setup complete** and list the allowed people.

### Publish it

11. Click **Deploy > New deployment**.
12. Click the gear next to "Select type" and choose **Web app**.
13. Set **Execute as** to **Me**, and **Who has access** to **Anyone**.
    - "Anyone" only means phones can reach the script. Nobody can see or change data without logging in with an allowed Gmail.
    - Do not choose "Anyone with Google account". The app will not work with it.
14. Click **Deploy** and copy the **Web app URL**. It starts with `https://script.google.com/macros/s/` and ends with `/exec`.

This is your **connection link**. Send it to yourself, because every phone needs it.

**Check it:** open the link in an incognito window. You should see `{"ok":true,"app":"milk-distribution","version":2}`.

---

## Part 2: Install the app (every phone)

1. Send `MilkApp-1.3.apk` to the phone by WhatsApp (as a *document*), Google Drive or USB cable.
2. Tap the file on the phone.
3. If the phone says it is not allowed to install unknown apps, tap **Settings**, turn on **Allow from this source**, and go back.
4. Tap **Install**.
5. If Play Protect warns about an unknown developer, tap **More details > Install anyway**. It appears because the app is not from the Play Store.
6. Open **Milk App**.
7. Optional: turn "Allow from this source" off again.

If it will not install:

| Phone | What to do |
|---|---|
| Samsung | Turn off **Settings > Security and privacy > Auto Blocker**, install, then turn it on again |
| Xiaomi, Redmi, Poco | Wait for the countdown on the warning, then accept |
| Any, "App not installed" | Remove any older Milk App first, after checking its top bar says "All saved to Google Drive" |

### Install on all phones before January 2027 if you can

Google is adding extra steps for apps from outside the Play Store. Four countries have them already, and the rest of the world
follows during 2027. News reports say this starts in January. No date for India has been published.

- Google has not said that apps already installed will stop working.
- After it reaches you, installing or **updating** the app may need a one-time "advanced flow": turn on developer mode,
  restart, wait one day, then allow unverified apps.
- To avoid that, register the app for free with a *limited distribution* account (up to 50 phones, no ID document) at
  <https://android.google.com/developerconsole>. The package name is `com.milkdistribution.app`.

Official details: <https://developer.android.com/developer-verification/guides/faq>

---

## Part 3: Log in (every phone)

1. Paste the **connection link**.
2. Type your Gmail address and tap **Send login code**.
3. Open the email "Milk App login code" (check Spam) and type the 6 digits. The code works for 10 minutes.
4. Tap **Log in**. The data downloads and the top bar turns green: **All saved to Google Drive**.

The owner and the people listed in `drive-backend/people.json` can log in from the start. The owner can add more in the app.

### Try it with two phones

1. On phone A, add a supplier under **People & Payments**, then save a milk entry.
2. Wait until the bar on phone A is green.
3. On phone B, open the app or tap **Sync & Users > Sync now**. The entry should be there.

---

## Importing from Excel

Open **☰ > Import from Excel**. Only `.xlsx` files work. You always see a preview before anything is saved.

- **Suppliers or customers:** fill in `templates/suppliers_sample.xlsx` or `templates/customers_sample.xlsx`
  (delete the example rows first). An ID already in the app gets the new name.
- **Monthly milk sheet:** the December.xlsx layout. Choose the month, and the milk type and rate for each block of suppliers.
  Entries already in the app are never changed. The dairy "Rate" column is read as the total amount.
- **Undo last import** takes back what the latest import added, on the phone that did it.

Upload the supplier list **before** the milk sheet, so suppliers have their names.

## Correcting an entry

On the **Supplier** or **Customer** page, tap the pencil next to the entry, fix it, and tap **SAVE CHANGES**.
The app shows the old and new values and asks you to confirm. The list shows the last 5 entries of the date
chosen at the top; use **All**, **AM**, **PM**, **Cow** or **Buffalo** to find others. For an older entry, change the date first.

## Everyday use

### Adding and removing people (owner only)

Open **Sync & Users**, type the person's Gmail and tap **Add person**. Then send them the APK and the connection link
(**Share link**). **Remove** stops access at once, and erases the data on their phone the next time it connects.

### When data is synced

- when the app is opened, a moment after every save, and every 5 minutes while it is open
- when you tap **Sync now**
- in the background about every 5 hours. Android picks the exact time and some phones delay it, but opening the app always syncs.

### The bar at the top

| Colour | Meaning |
|---|---|
| Green | Everything is in Google Drive |
| Orange | Saved on this phone but not in Drive yet, usually because there is no internet. You can keep working. |
| Red | Something needs attention. Read the message. |

**Do not uninstall the app, clear its data or log out while the bar is orange.** Those entries exist only on that phone.

### Two people changing the same thing

Different entries never clash, and customer balances always count everyone's entries and payments. If two people change the *same*
entry before syncing, the later change is kept and **Sync & Users** shows both versions so you can check.

### Backups

The data is in the owner's Drive, in the folder **Milk App Data**. **Do not edit, move to trash or delete those files.**
Once a month, use **Sync & Users > Save a backup file** and keep the file somewhere else.

---

## Bringing data from the old website

Skip this if the old online version has no records you need. On the computer, in the project folder:

    python tools/export_from_old_server.py https://YOUR-OLD-BACKEND.onrender.com

Send the resulting `milk_backup_from_server.json` to the owner's phone, and choose
**Sync & Users > Restore missing records from a file**. Do this **before** entering new data. Balances carry over, but the list of old
payments does not, because the old server cannot provide it.

---

## If something goes wrong

| Message | Fix |
|---|---|
| This email does not have access | The owner must add that exact Gmail under Sync & Users |
| Could not reach Google | Check the internet, and that the whole connection link was pasted |
| The connection link did not answer correctly | In script.google.com: **Deploy > Manage deployments**, and check **Execute as: Me** and **Who has access: Anyone** |
| No login code arrives | Check Spam, wait a minute and try again. Google allows about 100 emails a day. |
| Drive storage error | Check the owner's Drive is not full and the files in **Milk App Data** are not in the trash |

---

## For whoever maintains the app

**Keep a private copy of `android/keystore/`.** It is the app's signing key and is not stored in git. Without it phones refuse updates,
and everyone has to uninstall and reinstall.

**Build a new APK** (Windows, in the `android` folder): increase `versionCode` in `app/build.gradle`, then run

    set JAVA_HOME=C:\path\to\jdk-17
    gradlew.bat assembleRelease

The result is `app/build/outputs/apk/release/app-release.apk`. Install it over the old app; the data stays.

**Change the script:** edit `drive-backend/Code.gs`, run `python tools/make_drive_script.py`, paste the result over the old script, save, then
**Deploy > Manage deployments > Edit > Version: New version > Deploy**. This keeps the same link. "New deployment" would create a different one.

**Run the tests** (Node 22): `node --test tests/sync.test.js`
