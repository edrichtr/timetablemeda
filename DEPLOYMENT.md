# Deploy Mê Đá weekly scheduling

GitHub Pages serves employees at https://edrichtr.github.io/timetablemeda/ and managers at https://edrichtr.github.io/timetablemeda/?view=admin. Opening the repository folder with VS Code Live Server uses the same online Firebase project. Existing links to **medatime.html** forward to **index.html** with the same view and section.

For the separate local data on this Windows machine, run **scripts/start-local.cmd** or **npm run dev** with Node 22 and Java 21. Open http://127.0.0.1:5500/index.html?emulators=1 for employees or http://127.0.0.1:5500/index.html?emulators=1&view=admin for managers. The Firebase Hosting emulator at http://127.0.0.1:5000 uses the local backend by default. An existing Live Server on port 5500 can stay open. Press Ctrl+C and wait for the export to finish when stopping the services. The launcher restores Firebase Auth and Firestore together from the latest local export in **~/.meda-schedule**.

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

The GitHub Pages site and Live Server both use Firestore transactions for manager actions, including opening a week, locking registrations, archiving, and publishing. These actions work on the Spark plan. Deploy the Auth providers and database rules, provision the manager role, and prepare existing data before publishing the frontend.

```powershell
npx firebase deploy --project lichlammeda --only "auth,firestore:rules"
node functions/prepare.cjs lichlammeda
```

The preparation script adds the numeric deadline used by Firestore Rules to the current configuration. It also archives a publication left behind by the old week picker if that publication belongs to another week. If there is no configuration it initializes the current Vietnam registration cycle. It can be rerun. Registration and archive queries use the standard single-field index on **meda_regs.week** and collection reads on **meda_archive**. In a project with custom index exemptions, enable ascending collection-scope indexing for **meda_regs.week**. No composite index is required.

To run the Saturday rollover while the site is closed, deploy the scheduled function on a billing-enabled project with `npx firebase deploy --project lichlammeda --only functions:weeklyReset`. Confirm the job is enabled with cron **0 0 * * 6** and timezone **Asia/Ho_Chi_Minh** in Cloud Scheduler. On Spark, managers can advance the week from the website. Both paths archive the outgoing config and published cells. Registrations stay under their original week and become read-only.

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
