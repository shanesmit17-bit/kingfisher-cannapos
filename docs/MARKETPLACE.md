# KingFisher Marketplace (Phase 3) — plan

Full plan with diagram: https://claude.ai/artifact/PWeGBFd4uD4UqtGDkLQ7XM
Requested by Shane, 10 Dec 2026. Planning only; no dates (done when it's done).

## What it is
A private B2B trade floor inside CannaPOS. Vetted suppliers list stock; shop owners and managers
order it straight into CannaPOS stock. No public or consumer sales. Never claim "compliant" or
"certified"; the only badge is **KingFisher Verified** (documents checked).

## Roles
| Role | Can do |
| --- | --- |
| supplier_owner | Apply, company profile, listings (add/edit/pause/sold out/remove, update qty), orders, payouts, invite staff |
| supplier_staff | Listings, stock and orders (no payouts/profile) |
| Shop owner | Browse, order for any of their shops, approve orders over a manager's spend limit, rate, spend analytics |
| Shop manager | Browse, order for own shop up to a spend limit, receive into stock, rate |
| KingFisher admin | Approve/reject applications, verify docs, suspend, moderate listings, disputes, fees, categories |
Budtenders never see the marketplace. Suppliers never see shop sales/members or other suppliers.

## Supplier application (6 steps, save-and-continue)
1. Business: trading + legal name, type (individual grower, sole prop, Pty Ltd, co-op, private club), CIPC no. (optional), VAT no. (optional), year started, logo, bio
2. Contact: contact person + role, email, mobile, WhatsApp, office no., website, Facebook, Instagram
3. Location: physical + postal address, province, city, map pin, collection yes/no, delivery regions + fees
4. Supply: types (flower, pre-rolls, edibles, oils THC/CBD, concentrates, vapes + refills, CBD wellness, glass/accessories, packaging), grow method, monthly capacity, strains/lines
5. Trade terms: min order, price-break tiers, units (g, kg, unit, pack, case), lead time, payment terms, returns policy
6. Documents + consent: director ID, CIPC, VAT cert, permits held, lab certs (COA), photos, bank details + bank letter (ALL OPTIONAL: anyone can apply); POPIA consent + terms required.
Documents that a KingFisher admin has reviewed and approved earn a free KingFisher Verified badge.
Status: Submitted → Under review → More info needed → Approved / Declined (email each step). Docs in the private encrypted vault.

## Supplier portal
Dashboard · My listings (status chips Live/Paused/Sold out/Pending/Rejected; quick actions: update qty, mark sold out, pause/resume, edit, remove=archive) · Add listing (name, category, strain + genetics, THC/CBD %, grow method, harvest/production date, batch no., lab cert, up to 8 photos, unit, price, tiers, min order, step, qty, lead time, delivery/collection; Duplicate for new batch) · Orders (accept/decline, dispatch, waybill, delivery note) · Payouts + VAT statements · Profile + team (doc expiry reminders).
Accepting an order lowers listing qty; at 0 the listing auto-flips to Sold out. Optional low-stock alert.

## Shop side (Marketplace tab, owners + managers)
Browse/search/filter (price, THC/CBD, grow method, province, delivers to me, rating, Verified, in stock) · product + supplier pages · favourites with new-listing pings · smart restock ("Running low" suggestions, one-tap Reorder) · multi-supplier cart split into one order per supplier · spend limits + owner approval · tracking + messages · **Receive** creates stock batches automatically (product, supplier, strain, batch no., cost price, qty) · 1–5 star rating (quality, accuracy, delivery) · spend analytics into Admin Portal.

## Pricing and trust
Base price per unit + optional price breaks, min order, order step, available qty, lead time; prices ex VAT, VAT shown.
Ratings only from shops that received an order. Supplier scorecard (rating, on-time %, accuracy %, response time). Disputes within 48 h with photos. Audit log on every price/qty/status change.

## Revenue
Suppliers apply and list for FREE: no supplier plans, no featured listings, no verification fee.
Only income stream: order commission (% of delivered orders, charged to supplier). Built in, launches at 0%; Shane sets the rate later.
Payments: launch = shop pays supplier directly (EFT/COD/account); once commission is on, KingFisher invoices suppliers monthly.
Phase 4 = in-app payments with automatic split via a SA gateway that accepts this category (to be confirmed).

## Data (new tables, all with RLS)
suppliers, supplier_users, supplier_applications, supplier_documents, supplier_categories, supplier_regions,
listings, listing_price_tiers, listing_photos, marketplace_orders, marketplace_order_items, supplier_ratings,
marketplace_disputes, marketplace_fees. Reuses categories, shops, stock batches, audit log.

## Build order
0. Groundwork in Phase 1: when stock batches are built, give each batch a supplier and cost price.
1. Supplier sign-up + admin review
2. Supplier portal
3. Shop marketplace browsing
4. Ordering, receive into stock, ratings, disputes
5. Commission invoicing (0% at launch), payouts view, spend analytics, smart restock

## Decisions (Shane, 10 Dec 2026)
- Free to apply and list; no supplier plans, featured listings or verification fee.
- Commission kept in the system, launches at 0%.
- Anyone can apply; CIPC/ID/other documents optional.
- No early waiting list; supplier sign-up opens with Phase 3.
- Marketplace is for CannaPOS shops only.
- No seeds and clones.
