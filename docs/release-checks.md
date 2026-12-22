# News69 release checks

Use the development branch for review. The website and the Worker have different release histories. Record both live revisions immediately before any approved release. Keep the current saved intervals, tab locks, subscriber records, delivery controls and publishing watermarks. An owner must approve a production deployment and any changes to collection frequency.

## Run without live delivery

Use Python 3.12, Node 22, the project dependencies, pytest, SQLAlchemy and Playwright with Chromium. Install the JavaScript dependencies from the lockfile. The Python unit tests block native HTTP and Python sockets. The Node tests preload a network guard. Use a network-disabled test runner for both suites.

```sh
python -m pytest -q --ignore=tests/test_email_digest.py tests
node --require ./tests/network-guard.cjs --experimental-vm-modules --test tests/*.test.cjs tests/js/*.test.cjs
```

Run the email tests separately in a clean, network-disabled process. Set NEWS69_EMAIL_BRIDGE_PATH in the test environment to the approved local fixture directory. Keep fixtures, credentials and subscriber exports out of the public project. Each test uses a temporary database and a simulated provider. Confirm that all 28 cases pass. A missing fixture can cause the suite to skip tests. Count skipped cases as an incomplete check.

```sh
python -m pytest -q tests/test_email_digest.py
```

The browser checks intercept requests with a Flask test client and sample headlines. Set CHROMIUM_PATH to the installed executable. Use the browser APK controls only with the bundled Android release available. The endurance test takes 30 minutes of wall time.

```sh
export PYTHONPATH=.
export NEWS69_ANDROID_APK_ENABLED=true NEWS69_ANDROID_APK_VERSION=fixture NEWS69_ANDROID_APK_MINIMUM=8
python tests/browser_news_reading.py
python tests/browser_dashboard_status.py
python tests/browser_news_endurance.py
```

Use the existing Render dashboard integration workflow for a disposable local Worker and D1. It checks sign-in, request verification, invalid time increments, saved settings and conflicting edits. Never point its synthetic login at a live site.

## Approval and recovery

Review desktop and mobile previews with delivery disabled. Recheck the six schedules, source status, recent Worker failures, resource usage, database integrity, saved publishing records and the root ads.txt file. Confirm provider allowance and available Worker resources separately before increasing collection.

After approval, first verify the actual serving branches and the current production database binding. Use the tested revisions for the shared Worker and reader. Keep the existing storage format and delivery controls. Verify the six public sections and owner access after release. Record status immediately and continue checking for 24 hours. Compare failures and resource use with the preceding day, including gaps in scheduled saves and failed or repeated delivery jobs.

If a release breaks reading, owner access or data integrity, restore the previous compatible application revisions. If duplicate delivery is suspected, pause the affected sender and reconcile acknowledgements before resuming. Do not roll the entire live database back over newer subscriber consent, saved settings or already delivered jobs. See the existing rollout notes for split publishing records.
