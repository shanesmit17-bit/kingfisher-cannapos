// CannaPOS help centre (road to launch step 5): short, task-first how-to articles.
// Written for any shop, not one business. Menu names in **bold** match the app exactly.
import type { IconName } from "../components/Icon";
import { getSettings } from "../lib/settings";

export type Audience = "owner" | "manager" | "budtender" | "supplier";
export interface Block { h?: string; p?: string; steps?: string[]; tip?: string; list?: string[] }
export interface Article { slug: string; title: string; topic: string; summary: string; who: Audience[]; body: Block[]; keywords?: string }

const ALL: Audience[] = ["owner", "manager", "budtender"];
const LEAD: Audience[] = ["owner", "manager"];
const OWNER: Audience[] = ["owner"];
const SUP: Audience[] = ["supplier"];

export const TOPICS: { name: string; icon: IconName; blurb: string }[] = [
  { name: "Getting started", icon: "spark", blurb: "Find your way around and set up your shop." },
  { name: "Selling", icon: "checkout", blurb: "The till, payments, voids, offline and cash-ups." },
  { name: "Members", icon: "members", blurb: "Sign-ups, approvals, limits, tabs and rewards." },
  { name: "Stock", icon: "products", blurb: "Products, receiving, stock takes and ordering." },
  { name: "Your business", icon: "shops", blurb: "Staff, settings, reports, billing and hardware." },
  { name: "Payroll", icon: "cash", blurb: "Hours, leave, pay runs and payslips." },
  { name: "KingFisher Market", icon: "store", blurb: "For suppliers: listings, orders and getting verified." },
  { name: "Help & support", icon: "chat", blurb: "Report a problem or ask us anything." },
];

export const ARTICLES: Article[] = [
  // ── Getting started ──
  { slug: "getting-around", topic: "Getting started", who: ALL, title: "Getting around CannaPOS",
    summary: "The menu, quick search, workspaces and where to find help.",
    body: [
      { p: "CannaPOS works in any browser on a tablet, phone or computer. Everything you can do is in the menu on the left (on a phone, tap **Menu** at the top)." },
      { h: "Find anything fast", steps: ["Press **Ctrl K** (or tap the search bar at the top).", "Type a product, a member's name or number, or a screen like \"cash-up\".", "Press **Enter** to open it."] },
      { h: "Workspaces (owners and managers)", p: "After signing in you land on the workspace screen. **Owner HQ** shows all your branches together; a shop workspace is one branch's day-to-day. Switch any time from the card at the top of the menu." },
      { h: "Help is always one tap away", p: "Tap the **?** button at the top of any screen for help about that screen, a search of all articles, or to report a problem." },
      { tip: "For security, CannaPOS locks itself after 15 minutes without use. Unlock with your PIN." },
    ], keywords: "menu search ctrl k workspace hq navigate lock pin" },
  { slug: "set-up-your-business", topic: "Getting started", who: OWNER, title: "Set up your business",
    summary: "The setup wizard: business details, shops, staff, products and your first sale.",
    body: [
      { p: "New businesses start with a short setup wizard. You can leave it and come back: **Back to setup** shows at the top of every screen until it's done." },
      { steps: ["Add your business details (registered name, VAT number if you have one).", "Check your shop: address, trading hours and licence number.", "Choose your rules in **Business settings**: minimum member age, member limits and whether members need approval.", "Add products, or import them from your old system.", "Invite your staff and give each one a role.", "Register the counter tablet as a till and make a test sale."] },
      { tip: "The receipt says SALES SLIP until you add your VAT number, then TAX INVOICE." },
    ], keywords: "wizard setup welcome onboarding vat shop" },
  { slug: "import-your-data", topic: "Getting started", who: LEAD, title: "Bring your data from another system",
    summary: "Import members, products and stock from CSV or Excel, with a preview first.",
    body: [
      { steps: ["Open **Import data**.", "Choose what to import: members, products or stock.", "Upload a CSV or Excel file (exports from most POS systems work), or download our template.", "Match your columns to CannaPOS fields. Most are matched for you.", "Check the preview: duplicates and errors are flagged before anything is saved.", "Tap **Import**."] },
      { tip: "Made a mistake? An import can be undone for 7 days from the Import screen." },
    ], keywords: "csv excel xlsx import migrate template columns undo" },

  // ── Selling ──
  { slug: "make-a-sale", topic: "Selling", who: ALL, title: "Make a sale at the till",
    summary: "Find the member, add products, weigh, and take payment.",
    body: [
      { p: "Open **Open till** on a device registered as a till." },
      { steps: ["Find the member: scan their member QR, or search by name, phone, member number or ID number.", "Check the allowance gauge: it shows what they may still buy today and this month.", "Add products: scan the barcode or type in the search box. Products only appear once you search, which keeps the screen clean.", "For flower sold by weight, type the grams on the scale bar.", "Press **Pay** (or **Enter**), choose cash, card or a mix, and finish."] },
      { tip: "Card payments go through your own card machine. Confirm on the till once the machine says approved." },
    ], keywords: "till checkout sell sale pay cash card weigh scan member allowance" },
  { slug: "register-a-till", topic: "Selling", who: LEAD, title: "Register a device as a till",
    summary: "Sales can only be made on a registered till device.",
    body: [
      { steps: ["On the counter tablet, sign in as an owner or manager.", "Open **Tills**.", "Tap **Register this device as a till** and give it a name like \"Counter 1\".", "Hand it to your budtenders: they sign in with their staff code and PIN."] },
      { p: "Printers, scanners, scales and a cash drawer are set up per till under **Tills > Hardware**, on the till itself." },
    ], keywords: "till device register tablet counter" },
  { slug: "voids-and-refunds", topic: "Selling", who: ALL, title: "Void or refund a sale",
    summary: "Fix a mistake or give money back, with a reason that is logged.",
    body: [
      { steps: ["Open **Sales** and tap the sale.", "Choose **Void sale** (cancel it completely) or **Refund** (give back some or all items).", "Pick a reason and confirm."] },
      { p: "Stock goes back automatically and the member's allowance is restored. Every void and refund appears in the **Audit log**." },
    ], keywords: "void refund return cancel mistake" },
  { slug: "selling-offline", topic: "Selling", who: ALL, title: "Selling when the internet is down",
    summary: "Keep trading through load-shedding or a router problem.",
    body: [
      { p: "If the internet drops, the till keeps working. Sales are saved on the device and sent automatically when the connection is back." },
      { list: ["The top bar shows **Offline** and how many sales are waiting.", "Members and prices come from the last time the till was online.", "Sales over a limit or with low stock are flagged for a manager to check, not refused."] },
      { tip: "Cash-up waits until all offline sales have been sent. Don't clear the browser on a till while sales are waiting." },
    ], keywords: "offline internet load shedding outbox sync" },
  { slug: "cash-up", topic: "Selling", who: ALL, title: "Cash-up at the end of a shift",
    summary: "Count the drawer and see if you're over or short.",
    body: [
      { steps: ["Open **Cash-ups**.", "Tap **Count the drawer**: enter the float you started with and the cash counted now.", "Check the expected amount against what you counted.", "Add a note if you're over or short, then tap **Finish cash-up**."] },
      { p: "Owners see shortfalls on the Owner HQ dashboard under things that need attention." },
    ], keywords: "cash up drawer shift close end of day short over" },

  // ── Members ──
  { slug: "add-a-member", topic: "Members", who: ALL, title: "Add and approve a member",
    summary: "Sign up a new member with ID and photo, then approve them.",
    body: [
      { steps: ["Tap **New member**.", "Fill in their details and ID number. The ID number is stored encrypted.", "Take their photo and ID photo with the in-app camera.", "They accept the privacy notice on screen.", "A manager (or a budtender with approval rights) approves them under **Approvals**."] },
      { tip: "Owners can switch on instant approval or change the minimum age in **Business settings**." },
    ], keywords: "member signup new approve approval id photo popia" },
  { slug: "member-limits", topic: "Members", who: LEAD, title: "Member limits and allowances",
    summary: "Daily and monthly gram limits, set per business and per member.",
    body: [
      { p: "Default limits come from **Business settings**. You can change them for one member on their profile (**Daily limit** and **Monthly limit**, blank means unlimited)." },
      { p: "Products sold per unit that contain cannabis (like pre-rolls) count towards limits using their grams per item." },
    ], keywords: "limit allowance grams daily monthly" },
  { slug: "member-tabs", topic: "Members", who: LEAD, title: "Member tabs (on account)",
    summary: "Let trusted members pay later and settle up.",
    body: [
      { steps: ["At the till, choose **On account** as the payment (the member must be on the sale).", "See every open tab under **Member tabs**.", "When the member pays, open their tab and tap **Take payment**."] },
      { p: "A member's statement (from their profile) shows purchases, payments and points." },
    ], keywords: "tab account credit pay later statement" },
  { slug: "rewards", topic: "Members", who: LEAD, title: "Rewards points",
    summary: "Turn on loyalty points and let members pay with them.",
    body: [
      { steps: ["Open **Rewards** and switch it on.", "Set **Spend per point**, what **one point is worth**, when points can be used, and any welcome points.", "Members earn on every sale; the till shows their balance and lets them redeem."] },
      { p: "Voids and refunds take the points back automatically." },
    ], keywords: "loyalty points rewards redeem" },

  // ── Stock ──
  { slug: "add-products", topic: "Stock", who: LEAD, title: "Add products and prices",
    summary: "Products sold by weight or by unit, with barcodes and photos.",
    body: [
      { steps: ["Open **Inventory** and tap **Add product**.", "Choose the category, then whether it's sold by the gram or per unit.", "Set the price, strain details (THC/CBD %), and a reorder level.", "Add barcodes or QR codes (you can add more than one) and a photo."] },
      { tip: "Products arriving from KingFisher Market are added for you, hidden until you set a selling price." },
    ], keywords: "product price barcode category inventory photo" },
  { slug: "receive-stock", topic: "Stock", who: LEAD, title: "Receive stock and track movements",
    summary: "Book stock in and see every change in the ledger.",
    body: [
      { steps: ["Tap **Receive stock** (on Today, Inventory or a product).", "Enter the amount, cost price and expiry. A new product can get its first stock on the **Add product** screen.", "For corrections, use **Adjust stock** with a reason code."] },
      { p: "**Stock movements** shows every change with before and after amounts, who did it and why." },
    ], keywords: "receive stock delivery adjust ledger movements" },
  { slug: "stock-take", topic: "Stock", who: ALL, title: "Do a stock take",
    summary: "Count your stock and fix the differences.",
    body: [
      { steps: ["A manager taps **Start a stock take**.", "Staff tap **Start count** and count each product. Budtenders count blind: they don't see the expected amount.", "Tap **Hand in** when done.", "The manager reviews the differences and taps **Approve**."] },
    ], keywords: "stock take count variance" },
  { slug: "purchase-orders", topic: "Stock", who: LEAD, title: "Purchase orders",
    summary: "Order from your suppliers and receive against the order.",
    body: [
      { steps: ["Open **Purchase orders** and tap **New order**.", "Choose the supplier. Products at or below their reorder level are suggested.", "Save and send: share it by WhatsApp, email or print.", "When the delivery arrives, tap **Receive** on each line."] },
    ], keywords: "purchase order po supplier reorder" },
  { slug: "order-from-the-market", topic: "Stock", who: LEAD, title: "Order from KingFisher Market",
    summary: "Buy stock from approved suppliers, straight into your stock.",
    body: [
      { steps: ["Open **KingFisher Market**.", "Browse or search; filter by province, verified suppliers or in stock.", "Open a product to see photos, details and the supplier's terms, then **Add to cart**.", "In the cart, choose the shop and place the order. Each supplier gets its own purchase order.", "Track it on the order: Accepted, On the way, Delivered. Message the supplier there too.", "When it arrives, tap **Receive** on each line, then rate the supplier."] },
      { tip: "You pay suppliers directly on their own terms. KingFisher doesn't take payment for market orders." },
    ], keywords: "market marketplace supplier order cart buy" },

  // ── Your business ──
  { slug: "staff-and-logins", topic: "Your business", who: LEAD, title: "Staff, logins and PINs",
    summary: "Invite staff, choose roles and reset PINs.",
    body: [
      { list: ["**Owner**: everything, all branches.", "**Manager**: runs a shop: stock, staff, reports, approvals.", "**Budtender**: sells, signs up members, counts stock."] },
      { steps: ["Open **Staff & shifts** (or **People & logins** in Owner HQ).", "Add the person with their email and role.", "They get an email to choose a password; at the till they use their staff code and PIN."] },
    ], keywords: "staff login pin role invite manager budtender" },
  { slug: "business-settings", topic: "Your business", who: OWNER, title: "Business settings",
    summary: "Rules that make CannaPOS fit the way your shop works.",
    body: [
      { p: "Open **Business settings** in Owner HQ. Here you choose member rules (minimum age, ID evidence, instant approval, default limits), member number format, VAT, and more." },
      { tip: "Changes apply straight away to every till." },
    ], keywords: "settings rules age vat prefix" },
  { slug: "reports-and-hq", topic: "Your business", who: LEAD, title: "Reports and Owner HQ",
    summary: "Sales, best sellers, staff performance and what needs attention.",
    body: [
      { p: "**Owner dashboard** compares your branches and lists what needs attention: low stock, pending members, cash-up shortfalls and offline sales to check." },
      { p: "**Reports** shows sales by day, product, category, budtender and till, for any period." },
    ], keywords: "reports dashboard hq analytics sales performance" },
  { slug: "billing", topic: "Your business", who: OWNER, title: "Your plan and invoices",
    summary: "Choose a plan, pay, and download invoices.",
    body: [
      { steps: ["Open **Billing & plan** in Owner HQ.", "Choose monthly or yearly.", "Pay by card or EFT (EFT details are on the invoice).", "Download any invoice as a PDF."] },
      { p: "If a payment is late there are a few days of grace. After that the shop can still look up information but not sell until it's paid." },
    ], keywords: "billing plan invoice pay subscription licence" },
  { slug: "hardware", topic: "Your business", who: LEAD, title: "Printers, scanners and scales",
    summary: "Connect receipt and label printers, a cash drawer, scanner or scale.",
    body: [
      { p: "Everything works without extra hardware. To connect devices, open **Tills**, pick the till and tap **Hardware**, on that device." },
      { list: ["**Barcode scanners**: plug in a USB or Bluetooth scanner; it just works.", "**Receipt printer**: any ESC/POS printer; it can also open the cash drawer.", "**Label printer**: ZPL or TSPL printers for barcode stickers.", "**Scale**: supported scales connect by cable in Chrome or Edge."] },
      { tip: "Recommended: Epson TM-T20III slip printer and Bixolon XD3-40DEK label printer. Ask us for the full list." },
    ], keywords: "printer scanner scale drawer hardware label receipt" },

  // ── Suppliers ──
  { slug: "supplier-getting-started", topic: "KingFisher Market", who: SUP, title: "Getting started as a supplier",
    summary: "From sign-up to your first order.",
    body: [
      { steps: ["Sign up free on the KingFisher Market sign-up page and open the email we send you.", "Choose your password and fill in your **Business profile**: logo, about you, where you deliver, minimum order and payment terms.", "Add your listings with photos.", "KingFisher reviews your application. Once approved, shops can see and order your products."] },
      { tip: "Seeds and clones can't be sold on the market." },
    ], keywords: "supplier signup start approve profile" },
  { slug: "supplier-great-listings", topic: "KingFisher Market", who: SUP, title: "Create a great listing",
    summary: "Photos and honest details sell. Here's what shops look for.",
    body: [
      { steps: ["Open **My listings** and tap **Add a listing**.", "Add up to 8 clear photos. The first is the cover; use the arrows to reorder.", "Fill in the product: category, name, strain, THC/CBD %, grow method and harvest date.", "Write a description: look, smell, effect and what makes it special.", "Add details like terpenes, cure and packaging.", "Set your price, how much you have, the smallest order and the steps after that."] },
      { tip: "Keep stock up to date from **My listings**. At 0 a listing shows sold out by itself." },
    ], keywords: "listing photos description price stock supplier" },
  { slug: "supplier-orders", topic: "KingFisher Market", who: SUP, title: "Handle an order",
    summary: "Accept, send and done.",
    body: [
      { steps: ["New orders show on your **Dashboard** and under **Orders**.", "Open the order and tap **Accept order** (or **Decline** with a reason the shop will see). Accepting takes the amounts off your listed stock.", "Print the delivery note and pack the order.", "Tap **Mark as sent** and add the waybill or tracking number.", "The shop receives it into their stock and can rate you."] },
      { p: "Use **Messages** on the order to talk to the shop." },
    ], keywords: "order accept decline dispatch waybill delivery note" },
  { slug: "supplier-verified", topic: "KingFisher Market", who: SUP, title: "Get the KingFisher Verified badge",
    summary: "Upload documents to earn the badge shops trust.",
    body: [
      { steps: ["Open **Business profile** and scroll to **Documents**.", "Upload your CIPC registration, permit or licence, and lab certificates (COA). PDF or photo, up to 10 MB.", "KingFisher checks them. When one checks out, you get the Verified badge."] },
      { p: "Only KingFisher sees your documents, never shops." },
    ], keywords: "verified badge documents cipc permit coa" },

  // ── Payroll ──
  { slug: "payroll-start", topic: "Payroll", who: OWNER, title: "Set up payroll",
    summary: "From switched off to your first payslip.",
    body: [
      { steps: ["Open **Business settings**, tap the **Payroll** tab and switch payroll on.", "Open **Payroll** in the menu and type your PIN. Pay stays open for 10 minutes.", "Tap **People & pay**, then a name. Fill in their details and tap **Save details**.", "Set their pay: per hour, per month or commission only. Add a commission percentage if you want one.", "Do the same for everyone you pay."] },
      { tip: "Pay changes always have a start date. The old pay is kept, so past payslips never change." },
      { p: "CannaPOS checks every rate against the minimum wage for that job and stops a pay run that is below it. Commission-only staff get the minimum wage for their hours, with commission on top." },
    ], keywords: "payroll wages salary setup commission hourly monthly minimum wage" },
  { slug: "pay-run", topic: "Payroll", who: OWNER, title: "Do a pay run",
    summary: "Hours, extras, check, approve, pay.",
    body: [
      { steps: ["Make sure the hours are approved under **Hours & roster**.", "Open **Payroll** and tap **Start a pay run**.", "**Hours**: see what counts. **Extras**: add a bonus, commission or correction.", "**Check & approve**: open a trial payslip for each person. Red stops the run, amber only asks you why it's fine.", "Tap **Approve and lock**. Payslips are ready straight away.", "Pay from your own bank with the payment list, then tap **Mark all as paid**."] },
      { tip: "Found a mistake after approving? If nobody is paid yet, cancel the run. Otherwise add a correction to the next one." },
    ], keywords: "payroll pay run approve payslip eft bank bonus final" },
  { slug: "till-shorts-and-loans", topic: "Payroll", who: OWNER, title: "Till shorts, advances and loans",
    summary: "You decide every short. Nothing comes off by itself.",
    body: [
      { steps: ["When a cash-up is approved as short, it waits under **Payroll**, **Shorts & loans**.", "Tap **Decide**, then **Write it off** or **Deduct it**.", "To deduct, the law asks for a signed agreement, that you heard the person's side, and that it was their fault."] },
      { p: "A short never takes more than a quarter of someone's pay at a time. What is left carries over to the next pay day by itself." },
    ], keywords: "short shortage deduct write off advance loan cash-up" },
  { slug: "sars-figures", topic: "Payroll", who: OWNER, title: "Figures for SARS",
    summary: "The numbers to type into SARS eFiling.",
    body: [
      { steps: ["Open **Payroll**, then **SARS figures**.", "Pick the month. Tap PAYE, SDL or UIF to copy the amount.", "Type them into the EMP201 on SARS eFiling and pay by the date shown, normally the 7th.", "For the half-year and year-end, give your accountant the **Year pack**."] },
      { p: "CannaPOS sends nothing to SARS, and the year pack is not an IRP5." },
    ], keywords: "sars emp201 emp501 paye uif sdl irp5 tax efiling" },
  { slug: "check-hours", topic: "Payroll", who: LEAD, title: "Check and approve hours",
    summary: "Fix a forgotten clock-out, then lock the week.",
    body: [
      { steps: ["Open **Hours & roster**. Tap a person to see their days.", "Tap a time to fix it, or **Add** for a day with nothing. Always say why.", "Tap **Approve**. Approved days are locked and count for pay."] },
      { list: ["**Fill normal hours** adds a person's normal day to every empty working day.", "**Roster**: plan the week, then tap **Show staff**.", "**Leave**: approve or decline requests."] },
      { tip: "Managers can't approve their own hours or leave. The owner does that." },
    ], keywords: "hours timesheet roster shift leave approve clock overtime" },
  { slug: "my-time-and-pay", topic: "Payroll", who: ALL, title: "Clock in, leave and your payslips",
    summary: "Your time, your shifts and your pay.",
    body: [
      { steps: ["On the till, tap **Clock in or out** on the sign-in page, or **Staff clock** at the top.", "Type your staff ID and PIN, then tap **Clock in**, **Start break** or **Clock out**. Whoever is selling stays signed in."] },
      { list: ["**My time & pay** shows your hours, next shifts and leave. Tap **Ask for leave** to send a request.", "Type your PIN to see your payslips. They close by themselves after a minute and can't be saved on the till."] },
      { tip: "Forgot to clock out? Tell your manager what time you left." },
    ], keywords: "clock in out break payslip leave shift my time pay" },

  // ── Help & support ──
  { slug: "report-a-problem", topic: "Help & support", who: ["owner", "manager", "budtender", "supplier"], title: "Report a problem or ask a question",
    summary: "Send us a message with a screenshot, and follow the reply.",
    body: [
      { steps: ["Tap the **?** button at the top of the screen where it happened.", "Tap **Report a problem**.", "Say what you were doing and what went wrong. Include the screenshot if it helps (check it doesn't show anything private).", "Tap **Send**. Your device details are added for us automatically."] },
      { p: "Follow replies under **My requests**. A dot shows when we've answered. Reply there if it's not sorted yet, or close it when it is." },
    ], keywords: "report problem bug support help question ticket" },
];

// Which article helps on which screen (longest path wins).
export const PAGE_HELP: [string, string][] = [
  ["/checkout", "make-a-sale"], ["/sales", "voids-and-refunds"], ["/cash-up", "cash-up"], ["/tills", "register-a-till"],
  ["/members/new", "add-a-member"], ["/members", "add-a-member"], ["/approvals", "add-a-member"], ["/tabs", "member-tabs"], ["/rewards", "rewards"],
  ["/products", "add-products"], ["/stock-take", "stock-take"], ["/stock", "receive-stock"], ["/orders", "purchase-orders"], ["/suppliers", "purchase-orders"],
  ["/market", "order-from-the-market"], ["/staff", "staff-and-logins"], ["/settings", "business-settings"], ["/import", "import-your-data"],
  ["/welcome", "set-up-your-business"], ["/hq", "reports-and-hq"], ["/reports", "reports-and-hq"], ["/billing", "billing"],
  ["/payroll/deductions", "till-shorts-and-loans"], ["/payroll/sars", "sars-figures"], ["/payroll/people", "payroll-start"], ["/payroll/run", "pay-run"], ["/payroll", "pay-run"], ["/hours", "check-hours"], ["/my-time", "my-time-and-pay"],
  ["/today", "getting-around"], ["/start", "getting-around"], ["/support", "report-a-problem"],
  ["/supplier/listings", "supplier-great-listings"], ["/supplier/orders", "supplier-orders"], ["/supplier/profile", "supplier-verified"], ["/supplier", "supplier-getting-started"],
];
export function articleFor(path: string): Article | undefined {
  const hit = [...PAGE_HELP].sort((a, b) => b[0].length - a[0].length).find(([p]) => path === p || path.startsWith(p + "/"));
  return hit ? ARTICLES.find((a) => a.slug === hit[1]) : undefined;
}
export const forAudience = (who: Audience) => ARTICLES.filter((a) => a.who.includes(who) && (a.topic !== "Payroll" || who === "owner" || getSettings().payroll_on));
export function searchArticles(q: string, who: Audience): Article[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const text = (a: Article) => `${a.title} ${a.summary} ${a.keywords ?? ""} ${a.body.map((b) => [b.h, b.p, b.tip, ...(b.steps ?? []), ...(b.list ?? [])].join(" ")).join(" ")}`.toLowerCase();
  return forAudience(who)
    .map((a) => ({ a, score: words.reduce((s, w) => s + (a.title.toLowerCase().includes(w) ? 3 : 0) + (text(a).includes(w) ? 1 : 0), 0) }))
    .filter((x) => x.score >= words.length)
    .sort((x, y) => y.score - x.score)
    .map((x) => x.a);
}
