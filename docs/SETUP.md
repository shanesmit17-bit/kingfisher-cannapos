# Setting up CannaPOS (one time)

These steps connect the code to the database (Supabase) and the website host (Cloudflare). No coding needed.
Secret keys are typed straight into GitHub, Supabase or Cloudflare. Never paste them into a chat.

## A. Supabase (the database)

1. Supabase → **New project**. Name: `kingfisher-cannapos`. Region: **Frankfurt (eu-central-1)**. Pick a strong database password and save it in your password manager.
2. **Authentication → Sign In / Providers → Email**: turn **off** "Allow new users to sign up". Turn on "Confirm email".
3. **Authentication → Multi-Factor**: make sure **TOTP (authenticator app)** is enabled.
4. **Authentication → URL Configuration**: Site URL = the Cloudflare address from part C (add it after part C).
5. **Project Settings → API**: note the **Project URL**, the **anon / publishable key**, and the **project reference** (the short code in the URL).
6. **Account (top right) → Access Tokens → Generate new token**, name it `github-deploy`.

## B. GitHub (automatic database updates)

Repository → **Settings → Secrets and variables → Actions → New repository secret**, add three:

| Name | Value |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | the token from A6 |
| `SUPABASE_DB_PASSWORD` | the database password from A1 |
| `SUPABASE_PROJECT_REF` | the project reference from A5 |

Then **Actions → Deploy database → Run workflow**. Green tick = the database is built.

## C. Cloudflare Worker (the website)

1. Cloudflare → **Workers & Pages → Create → Import a repository** → choose `kingfisher-cannapos`. Every push to `main` then goes live by itself.
2. Build command `npm run build`. The rest comes from the repository's Wrangler settings.
3. **Build variables**: `VITE_SUPABASE_URL` = Project URL, `VITE_SUPABASE_ANON_KEY` = anon key. Also add `NODE_VERSION` = `22`.
4. The address looks like `https://kingfisher-cannapos.<account>.workers.dev`.
5. Back in Supabase step A4, set that address as the Site URL and add it with `/**` at the end to Redirect URLs. Also add the exact address (starting with `https://`, no slash at the end) to **Edge Functions → Secrets → `ALLOWED_ORIGINS`** (several addresses: separate them with commas). Without it, staff changes, sign-up and card payments are refused. Do this for a new setup and after a move.
6. Moved here from Cloudflare Pages? Remove every `pages.dev` address from Supabase: **Authentication → URL Configuration → Redirect URLs**, and `ALLOWED_ORIGINS`. Keep the Worker address from step 5 in both.

## D. First sign-in (owner)

1. Supabase → **Authentication → Users → Add user → Create new user**: your email and a strong password, tick "Auto confirm".
2. Open the Cloudflare address → pick **Owner or manager** → sign in.
3. Fill in **Set up your business**.
4. Scan the QR code with Google or Microsoft Authenticator, type the code. You're in.
5. **Tills → Register this device as a till** on the counter tablet, then **Staff → Add staff member** for each budtender.

When kingfisherpos.co.za is bought: add it under the Cloudflare Worker → Settings → Domains & Routes, then update the Supabase Site URL and add it to `ALLOWED_ORIGINS`.

## Hardware

Printers, cash drawer and label recommendations: see [HARDWARE.md](HARDWARE.md).
Supported devices and browsers (and the compatibility test results): see [DEVICES.md](DEVICES.md).
