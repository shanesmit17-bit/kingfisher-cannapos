<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/kingfisher-logo-dark.webp">
    <img src="public/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS Retail Solutions" width="420">
  </picture>
</p>

<h3 align="center">One Platform. Total Control.</h3>

<p align="center">
  The point-of-sale and shop management system for cannabis retail and members' clubs in South Africa.<br>
  Tills, stock, members, suppliers and every branch, in one place.
</p>

---

![Owner dashboard comparing four branches, with sales, trends and what needs attention](docs/images/owner-hq.webp)

<sub>All screenshots show made-up demo data.</sub>

## What it does

CannaPOS runs in the browser on a tablet, phone or PC. A shop needs no special hardware to start, and keeps selling when the internet goes down.

| Area | What's built |
| --- | --- |
| **Till** | Search or scan, sell by weight or unit, split payments, member tabs and points. Shows each member's daily and monthly allowance before the sale. Voids, refunds and cash-up. |
| **Offline selling** | Cash and card sales carry on without internet. They are kept on the till and sent when the connection returns. |
| **Members** | Sign-up with ID and photo, approval by a manager, member QR cards, limits per member, statements, tabs with credit limits, and rewards points. |
| **Stock** | Deliveries with cost and expiry, a ledger of every movement, low-stock alerts, days of cover, blind stock takes and label printing. |
| **Buying** | Suppliers, purchase orders and part deliveries, received straight into stock. |
| **KingFisher Market** | A private wholesale marketplace. Suppliers get their own portal for listings and orders; shops order from several suppliers in one cart. |
| **Owner HQ** | All branches side by side: sales, best sellers, busiest hours, staff performance, member loyalty and what needs attention. |
| **Staff** | Owner, manager and budtender roles, staff codes with PINs, shifts, and an audit log. |
| **Payroll** | Staff clock on the till, timesheets, roster and leave. Pay per hour, per month or on commission, with PAYE, UIF, overtime, Sunday and public holiday pay worked out. Payslips behind a PIN, till shorts the owner decides on, and the figures to type into SARS eFiling. Off until the owner switches it on. |
| **Running the platform** | Business sign-up, licences, plans and invoices, a help centre in the app, support requests, and import from CSV or Excel. |

Card sales at the till are taken on the shop's own card machine and recorded in CannaPOS.

### The till

![The till with a member selected, their allowance, search results and a sale ready to pay](docs/images/checkout.webp)

### Inventory

![Inventory grouped by category with stock levels, days of cover and prices](docs/images/inventory.webp)

## How it's built

```mermaid
flowchart LR
  A["CannaPOS app<br>React + TypeScript"] -->|signed-in requests| B["Supabase<br>sign-in, API, file storage"]
  A -->|staff, PIN and billing actions| C["Edge Functions"]
  B --> D[("PostgreSQL<br>row-level security + business rules")]
  C --> D
  A <-->|offline sales| E["Storage on the till"]
  F["Cloudflare Workers"] -->|serves| A
```

- **The database makes the decisions.** Prices, stock, limits and permissions are checked in PostgreSQL, so changing the app in a browser doesn't get around them.
- **A lost connection doesn't sell twice.** Each sale carries its own reference, so sending it again returns the first result. Refunds, tab payments, deliveries and market orders work the same way.
- **Stock is locked while a sale is saved**, so two tills can't sell the same last item online. Offline sales that go over stock are flagged for a manager.
- **Money is stored in whole cents**, never as decimals.

| Folder | What it is |
| --- | --- |
| [`src/`](src) | The app: till, back office, Owner HQ, marketplace and supplier portal |
| [`supabase/migrations/`](supabase/migrations) | The database design, business rules and security rules, one file per change |
| [`supabase/functions/`](supabase/functions) | Server functions: PIN sign-in, staff, sign-up, billing, licences, member files and order emails |
| [`supabase/tests/`](supabase/tests) | Database and security tests |
| [`tests/`](tests) | Unit tests for checkout, offline selling, retries and exports |
| [`docs/`](docs) | Set-up, supported devices and hardware |

## Security and privacy

- **Every table has row-level security**, so each business sees only its own data and staff see only what their role allows.
- **PINs are hashed** and lock for 15 minutes after 5 wrong tries. Budtenders can only sign in with a PIN on a registered till.
- **ID numbers are encrypted**, and ID photos are kept in private storage.
- **The audit log is append-only.** Nobody can edit or delete an entry through the app, the owner included.
- **Two-step sign-in** with an authenticator app is built for owners and managers. It must be switched on before a business starts using real customer data.

## Quality checks

Every pull request runs a type check, the unit tests and a production build. It also builds the whole database from scratch and runs the security tests against it. Database changes only ever move forward, through numbered migrations.

See [supported devices and browsers](docs/DEVICES.md) for what was tested.

## Status

CannaPOS is in **pre-launch testing**. The features above are built and running on a test system. Still to come before the first live shop: trials with real shop hardware, live subscription payments and the launch security settings.

## Run it yourself

You need Node.js 22 and a Supabase project. The [set-up guide](docs/SETUP.md) covers Supabase and Cloudflare step by step.

```bash
npm install
cp .env.example .env.local   # fill in the Supabase URL and anon key
npm run dev
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Checks the TypeScript |
| `npm test` | Runs the unit tests |
| `npm run build` | Makes the production build |

Recommended printers, scanners and scales are in [HARDWARE.md](docs/HARDWARE.md).

## Copyright

Copyright © 2026 KingFisher Retail Solutions. **All rights reserved.**

This code is public so that it can be viewed and evaluated. No licence is given to use, copy, change, share or sell it, or any part of it, without written permission. The KingFisher name, logo and artwork are covered too. Open-source packages used by the project keep their own licences.

To ask about licensing or buying CannaPOS, contact the owner of this repository.
