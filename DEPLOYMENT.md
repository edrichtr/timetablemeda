# Deploy Mê Đá weekly scheduling

GitHub Pages serves employees at https://edrichtr.github.io/timetablemeda/ and managers at https://edrichtr.github.io/timetablemeda/?view=admin. Opening the repository folder with VS Code Live Server uses the same online Firebase project. Existing links to **medatime.html** forward to **index.html** with the same view and section.

For the separate local data on this Windows machine, run **scripts/start-local.cmd** or **npm run dev** with Node 22 and Java 21. Open http://127.0.0.1:5500/index.html?emulators=1 for employees or http://127.0.0.1:5500/index.html?emulators=1&view=admin for managers. The Firebase Hosting emulator at http://127.0.0.1:5000 uses the local backend by default. An existing Live Server on port 5500 can stay open. Press Ctrl+C and wait for the export to finish when stopping the services. The launcher restores Firebase Auth and Firestore together from the latest local export in **~/.meda-schedule**.

## Prepare access and existing records

1. In Firebase Console, select **lichlammeda → Authentication → Sign-in method** and enable **Anonymous** for employees and **Email/Password** for managers. Under **Users**, create or reuse an individual email account for each manager. Under **Settings → Authorized domains**, include the site's actual hostname and 127.0.0.1 if using Live Server locally.
2. For each manager create **meda_roles/{Firebase Auth UID}** with the string field **role** set to **admin**. Employees open **index.html** directly. Firebase assigns a browser-local anonymous UID that owns their weekly entry. Anyone with the employee link can register and see the current published schedule. Names and selected shifts save automatically. Pending edits are kept in that browser until Firestore confirms them. On a shared device, **Người tiếp theo** finishes the current entry and opens a fresh anonymous session for the next employee. Earlier entries stay on the manager roster. Clearing site data or switching devices starts a new identity.
3. Managers open **index.html?view=admin** and sign in. Their email session uses per-tab storage and a separate Firebase app. Existing manager accounts and roles carry over. Historical records and current registrations keep their original owners. For existing employee-account entries, managers can see them in the roster. An anonymous session cannot reclaim an entry by entering someone else's name. The rules still support existing authenticated employee tabs and their operator-assigned legacy registration IDs during rollout.
4. Use Node.js 22 and a Firebase project operator account. The production release uses Firebase Spark for Auth and Firestore, GitHub Pages for the site, and Google Apps Script for the form and background jobs. [Firestore free quotas](https://firebase.google.com/docs/firestore/quotas#free_quota)

```powershell
npm ci
npm run build
npx firebase login
```

## Apply the release

The manager sign-in form accepts the username **admin** and existing manager email addresses. **ADMIN_LOGIN_EMAIL** in **js/constants.js** selects the Firebase account for **admin**. The local demo uses **admin@meda.test**. For production, set this constant to the intended manager's Firebase Auth email before deploying Hosting, and set the password on that same Firebase account. Its UID must have the existing **admin** role. Update the mapping if the account email changes.

The GitHub Pages site and Live Server both use Firestore transactions for manager actions, including opening a week, locking registrations, archiving, and publishing. Deploy the Firestore rules and provision manager roles before publishing the frontend. Enable the two sign-in providers through Firebase Console when setting up a new project.

```powershell
npm run deploy -- --project lichlammeda
```

The workweek runs **Monday – Friday** (`Thứ 2` – `Thứ 6`). After Friday ends, the next registration window is prepared in Firestore to open automatically on **Saturday 00:00** and close on **Monday 00:00**, Vietnam time, using server time. Administrators can customize the automatic opening day/time, closing day/time, or toggle automatic rollovers directly from **Quản lý lịch → Tự động mở & đóng đơn hàng tuần**. Apps Script archives the outgoing week and plans the next window. No composite index is required. Keep the standard single-field indexes on **meda_regs.week**, **meda_regs.ts**, **meda_regs.updatedAt**, **meda_checklist_submissions.submittedAt**, and the due-time fields used by the worker.

## Connect the Google Form and Zalo Bot

1. In the website’s **Nhân viên** page, add the roster with unique codes and mark the staff expected to register each week as active. Give staff their codes. A registration without a code is matched only if its name identifies one employee.
2. Create a **private standalone project** in [Google Apps Script](https://script.google.com/home) under a Google account with edit access to the checklist Form and Firestore data access in lichlammeda, such as **Cloud Datastore User**. Paste **scripts/google-form-checklist.gs** into `Code.gs`. In **Project Settings**, show the `appsscript.json` manifest and replace its contents with **scripts/appsscript.json**. The worker uses the owner's Google authorization for Firestore REST. [Firestore REST authentication](https://firebase.google.com/docs/firestore/use-rest-api#authentication_and_authorization)
3. Under **Project Settings → Script properties**, set **MEDA_FORM_ID** to the ID between `/forms/d/` and `/edit` in the owner's Form link. Set **ZALO_BOT_TOKEN** and **ZALO_ADMIN_CHAT_ID**. The admin can message the bot to obtain `message.chat.id` from `getUpdates` when the bot has no webhook, or use the ID from the bot's existing incoming-message handler. The queue persists while the Zalo settings are missing. [Zalo Bot setup](https://docs.zaloplatforms.com/docs/BOT/create_bot)
4. Make employee, work date, and shift questions required in the Form. The script recognizes labels including **Mã nhân viên**, **Tên nhân viên**, **Ngày làm**, and **Ca làm**. Run `medaListQuestions` to see question IDs if the labels differ or are ambiguous. Set **EMPLOYEE_ITEM_ID**, **DATE_ITEM_ID**, and **SHIFT_ITEM_ID** to those IDs and rerun `medaInstall`. Use a date with year and shift labels from the site or `C`, `T1`, and `T2`. For month-first localized dates, set **CHECKLIST_DATE_ORDER** to `MDY`. Responses appear in the manager dashboard even when shift matching is awaiting these settings.
5. Publish the Form with responder access for staff and allow repeated submissions for separate shifts. Run `medaInstall` and authorize the Google access prompt. It saves the Form's responder URL for the inline checklist on the employee page. Check the two installed triggers, `medaOnChecklistSubmit` and `medaScheduledWork`. The first attempts to deliver each new response immediately. The clock checks every five minutes during normal operation and more frequently near shift end and the registration boundaries. It replays temporary failures by Google Forms response ID. [Google Forms responder access](https://support.google.com/docs/answer/2839588) · [Apps Script triggers](https://developers.google.com/apps-script/guides/triggers/installable)
6. Publish a schedule on the site and submit one checklist inside the employee page for an assigned shift. Verify the admin’s Zalo chat and **Hiệu suất → Câu trả lời checklist theo ngày nộp**. This panel shows responses received after the connection is activated.

Each assigned shift is measured from the end time shown on the published schedule (16:00, 20:00 or 22:00). Tracking starts with shifts that begin after the Form is connected. The check for missing checklists allows one minute for in-flight submissions. An answer after the scheduled end counts as late using Google's original submission time. A late submission updates the monthly counts and sends its answers to Zalo. Unmatched responses still reach the admin. Delivery timing depends on Apps Script and Zalo, while Firestore enforces the registration window independently of trigger timing. [Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas)

Zalo receives notifications through the unified queue (`meda_zalo_queue`) and optional Apps Script Web App webhook (`doPost`): weekly window opening/closing, saved registration choices after a short pause in edits, draft schedules and missing registrations at the cutoff, newly published schedules, 30-minute overdue start-of-shift checklist alerts, and all checklists submitted directly on the site (**Báo cáo ĐẦU CA** & **Báo cáo CUỐI CA / Kiểm kê / Seeding**) or via Google Form. Managers can toggle individual Zalo events, inspect the queue, retry failed messages, copy messages, sync checklist & performance tables directly to Google Sheets (`Checklist_DauCa`, `Checklist_CuoiCa_KiemKe`, `DanhGia_HieuSuat`, plus optional Google Drive photo storage in `MeDa_Checklist_Photos`), or download 1-click CSV exports directly from **Checklist & Sheet** and **Hiệu suất**. Set Script Property `MEDA_SHEET_ID` (or save the Google Sheet URL/ID in **Checklist & Sheet → Google Sheet & Xuất file**) to enable automatic periodic sync. The **Hiệu suất** table scores each employee (0–100) from start-of-shift 30-minute timeliness, end-of-shift timeliness, checklist item completion, Seeding totals, and weekly registration adherence.

## Verify locally

Use Java 21 or newer for the Firestore emulator and a local Google Chrome installation for the headless browser test. Install the test fixtures with `npm --prefix functions ci`. The test project **demo-meda** uses disposable data and local authentication. To use Microsoft Edge, set **CHROME_CHANNEL** to **msedge**.

```powershell
npm test
npm run test:integration
```

The integration test signs in through the site, checks the employee actions and staff access, downloads the current and historical PDFs to **test-results**, and exercises Firestore REST, the planned registration window, checklist recovery, and the monthly report. Zalo delivery is simulated in this test. Check **Executions** in Apps Script for live runs.

## Files changed in this release

| Area | Files |
| --- | --- |
| Site and legacy entry point | `index.html`, `medatime.html`, `css/styles.css` |
| Application | `js/app.js`, `js/constants.js`, `js/firebase-service.js`, `js/pdf-export.js`, `js/scheduler.js`, `js/utils.js`, `js/weekly-reset.js` |
| Browser dependencies and font | `scripts/build.mjs`, `js/vendor/firebase.js`, `js/vendor/pdf.js`, `js/vendor/DejaVuSans.ttf`, `js/vendor/DejaVu-LICENSE.txt` |
| Database and worker | `firebase.json`, `firestore.rules`, `functions/cycle.js`, `functions/workforce.js`, `functions/checklist.js`, `functions/zalo.js` |
| Apps Script | `scripts/google-form-checklist.gs`, `scripts/appsscript.json`, `scripts/apps-script-entry.cjs`, `scripts/firestore-rest.cjs`, `scripts/spark-operations.cjs` |
| Project and verification | `package.json`, `package-lock.json`, `.gitignore`, `tests/calendar.test.js`, `tests/integration.mjs`, `DEPLOYMENT.md` |
