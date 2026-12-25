# KingFisher CannaPOS

**One Platform. Total Control.** The point-of-sale system for cannabis retail, by KingFisher Retail Solutions.

## What's in here

| Folder | What it is |
| --- | --- |
| `src/` | The CannaPOS app that runs in the browser on the till tablet and on managers' devices (React + TypeScript). |
| `supabase/migrations/` | The database design and its security rules, one file per change. |
| `supabase/functions/` | Small server functions: PIN sign-in for tills, and staff management. |
| `supabase/tests/` | Security tests that run on every change. |
| `.github/workflows/` | Automatic checks, and automatic database updates when code reaches `main`. |
| `docs/` | Set-up guide and build notes. |

## Build stages (Phase 1)

1. **Foundations** — logins and roles, two-step verification for managers and owners, registered tills, PIN sign-in, staff rights, audit log. ✅ in this version
2. Members and ID verification
3. Products and stock (every product type)
4. Checkout with name, barcode and QR search
5. Offline mode

## Security in one paragraph

Every table has row-level security, enforced by the database itself. Shop operations (staff, tills, stock, cost prices,
audit) are limited to the staff member's own shop; the owner sees all shops. Members belong to the business, so staff at
any of its shops can look a member up (they can shop at every branch); ID documents are only viewable by approvers, and
full ID numbers are never shown. Managers and owners need a code from an authenticator app every time they sign in;
budtenders can only sign in with their PIN on a registered till (removing the till ends their session), and a PIN locks
for 15 minutes after 5 wrong tries. PIN and till secrets are stored as one-way hashes
that no app user can read. Every change is written to an audit log that nobody, the owner included, can edit or delete.

See [docs/SETUP.md](docs/SETUP.md) to connect Supabase and Cloudflare.

## For developers

```bash
npm install
cp .env.example .env.local   # fill in the Supabase URL and anon key
npm run dev
```
