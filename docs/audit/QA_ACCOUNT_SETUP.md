# QA temporary account setup (staging only)

Target: Supabase staging `tklsdqfuzbyyaxqezlab`. Production (`rauxyrqvebyupdbhfwdz`) is never used.

1. In the staging dashboard (Auth > Users) create a temporary user (e.g. `qa-temp-<date>@example.test`) with a strong random password. Never reuse owner credentials.
2. Run the app locally against staging (`.env.local` with the staging URL/anon key): `npm run dev -- -p 3100`.
3. Export credentials in memory (or copy `.env.qa.example` to the git-ignored `.env.qa`):
   ```powershell
   $env:QA_APP_URL="http://127.0.0.1:3100"; $env:QA_TEST_EMAIL="..."; $env:QA_TEST_PASSWORD="..."
   npm run qa:e2e
   ```
4. Delete the temporary user when finished.

## Safety guards in `scripts/qa/filet-e2e-multidevice-staging.mjs`
- Exit 2 unless the `QA_APP_URL` host is localhost or explicitly listed in `QA_ALLOWED_HOSTS`.
- Refuses hosts containing `production` or the production project ref.
- Every browser context aborts requests to any Supabase project other than the QA ref.
- Credentials come from env only and are never logged.
- Without credentials or Playwright it exits 2 ("BLOCKED"); it never fakes a pass.
