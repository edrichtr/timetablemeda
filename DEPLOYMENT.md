# Deploy Mê Đá weekly scheduling

On this Windows machine, run **scripts/start-local.cmd** after a reboot. With Node 22, Java 21 and the project dependencies installed, **npm run dev** also starts the local services. Wait for the emulators to report ready, then open http://127.0.0.1:5500/index.html?view=admin or use the manager link on the employee page. An existing Live Server on port 5500 can stay open. Press Ctrl+C and wait for the export to finish when stopping the services. The launcher restores Firebase Auth and Firestore together from the latest local export in **~/.meda-schedule**.

Loopback sites use the emulators by default. To explicitly test the deployed backend on localhost, add **emulators=0** to the query string. Published sites use the Firebase project configured in **js/constants.js**.

## Prepare access and existing records

1. In Firebase Console, select **lichlammeda → Authentication → Sign-in method** and enable **Anonymous** for employees and **Email/Password** for managers. Under **Users**, create or reuse an individual email account for each manager. Under **Settings → Authorized domains**, include the site's actual hostname and 127.0.0.1 if using Live Server locally.
2. For each manager create **meda_roles/{Firebase Auth UID}** with the string field **role** set to **admin**. Employees open **index.html** directly. Firebase assigns a browser-local anonymous UID that owns their weekly entry. Anyone with the employee link can register and see the current published schedule. Names and selected shifts save automatically. Pending edits are kept in that browser until Firestore confirms them. On a shared device, **Người tiếp theo** finishes the current entry and opens a fresh anonymous session for the next employee. Earlier entries stay on the manager roster. Clearing site data or switching devices starts a new identity.
3. Managers open **index.html?view=admin** and sign in. Their email session uses per-tab storage and a separate Firebase app. Existing manager accounts and roles carry over. Historical records and current registrations keep their original owners. For existing employee-account entries, managers can see them in the roster. An anonymous session cannot reclaim an entry by entering someone else's name. The rules still support existing authenticated employee tabs and their operator-assigned legacy registration IDs during rollout.
4. Use Node.js 22, a project operator account with Firebase deploy permissions, and the Blaze plan for scheduled Functions. Enable the Cloud Scheduler API for the project. Firebase CLI authentication and Application Default Credentials for the preparation script are separate. For a local operator account with Google Cloud CLI installed, run the commands below from the project root.

```powershell
npm ci
npm --prefix functions ci
npm run build
npx firebase login
gcloud auth application-default login
gcloud auth application-default set-quota-project lichlammeda
```

## Apply the release

The manager sign-in form accepts the username **admin** and existing manager email addresses. **ADMIN_LOGIN_EMAIL** in **js/constants.js** selects the Firebase account for **admin**. The local demo uses **admin@meda.test**. For production, set this constant to the intended manager's Firebase Auth email before deploying Hosting, and set the password on that same Firebase account. Its UID must have the existing **admin** role. Update the mapping if the account email changes.

Enable the providers and prepare the manager role documents first. Deploy rules and functions before the frontend. Refresh open tabs after rollout. To roll back the session change, restore the previous frontend and rules, then disable the Anonymous provider if it is no longer used. Managers retain access to all saved registrations, including entries created by anonymous sessions.

```powershell
npx firebase deploy --project lichlammeda --only firestore:rules
node functions/prepare.cjs lichlammeda
npx firebase deploy --project lichlammeda --only "functions:weeklyReset,functions:updateWeek,functions:manualReset"
npx firebase deploy --project lichlammeda --only hosting
```

The preparation script adds the numeric deadline used by Firestore Rules to the current configuration. It also archives a publication left behind by the old week picker if that publication belongs to another week. If there is no configuration it initializes the current Vietnam registration cycle. It can be rerun. Registration and archive queries use the standard single-field index on **meda_regs.week** and collection reads on **meda_archive**. In a project with custom index exemptions, enable ascending collection-scope indexing for **meda_regs.week**. No composite index is required.

In Cloud Scheduler, confirm that **firebase-schedule-weeklyReset-asia-southeast1** is enabled with cron **0 0 * * 6** and timezone **Asia/Ho_Chi_Minh**. The event's scheduled instant selects the week. Its transaction archives the outgoing config and published cells and advances the active week. Registrations stay under their original week and become read-only. Existing archives with an embedded registrations array are also supported. The existing manualReset HTTP function is deployed with private IAM invocation. Inspect its Cloud Run permissions after upgrading an older deployment.

The default cutoff is Friday at 18:00 Vietnam time in the work week. The previous capacity carries forward. A manager can lock early, reopen an expired deadline, edit the cutoff, or advance to a later Monday. A changed cutoff resumes deadline-based behavior. Advancing manually uses the same archive transaction as the scheduled job.

## Verify locally

Use Java 21 or newer for the Firestore emulator and a local Google Chrome installation for the headless browser test. The test project **demo-meda** uses disposable data and local authentication. To use Microsoft Edge, set **CHROME_CHANNEL** to **msedge**.

```powershell
npm test
npm run test:integration
```

The integration test signs in through the site, downloads the current and historical PDFs to **test-results**, extracts and checks their Unicode text and page bounds, and sends duplicate scheduling events to the emulated background handler. The Firebase console's Cloud Scheduler execution history is the place to confirm a real production invocation.

[Firebase scheduled functions](https://firebase.google.com/docs/functions/schedule-functions) · [Firestore role conditions](https://firebase.google.com/docs/firestore/security/rules-conditions)

## Files changed in this release

| Area | Files |
| --- | --- |
| Site and legacy entry point | `index.html`, `medatime.html`, `css/styles.css` |
| Application | `js/app.js`, `js/constants.js`, `js/firebase-service.js`, `js/pdf-export.js`, `js/scheduler.js`, `js/utils.js`, `js/weekly-reset.js` |
| Browser dependencies and font | `scripts/build.mjs`, `js/vendor/firebase.js`, `js/vendor/pdf.js`, `js/vendor/DejaVuSans.ttf`, `js/vendor/DejaVu-LICENSE.txt` |
| Database, hosting and backend | `firebase.json`, `firestore.rules`, `functions/index.js`, `functions/cycle.js`, `functions/prepare.cjs`, `functions/package.json`, `functions/package-lock.json` |
| Project and verification | `package.json`, `package-lock.json`, `.gitignore`, `tests/calendar.test.js`, `tests/integration.mjs`, `DEPLOYMENT.md` |
