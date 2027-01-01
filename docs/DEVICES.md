# Devices and browsers CannaPOS supports

Checked in the road-to-launch step 6 compatibility run (12 Dec 2026). For printers, scanners and scales, see [HARDWARE.md](HARDWARE.md).

## Supported

| Device | Browser | Notes |
|---|---|---|
| Windows, Mac or Linux PC / laptop | Chrome or Edge 92+ (2021 on), Brave, Firefox 115+, Safari 15.4+ | Chrome or Edge is needed to pair USB/serial printers, scales and pole displays. |
| Android tablet or phone | Chrome 92+, Samsung Internet 16+, Brave, Edge | USB receipt printers can be paired. Serial scales can't: type the weight. |
| iPad or iPhone | Safari on iPadOS / iOS 15.4+ (any browser on iPad uses Safari's engine) | No USB or serial devices from a browser: use Print window (AirPrint), a Bluetooth scanner in keyboard mode and typed weights. |
| Screens | 360 px phones up to 2560 px monitors | Every screen was checked at 8 sizes, both portrait and landscape tablets. |

The build is compiled for exactly these browsers (`build.target` in `vite.config.ts`), so newer JavaScript is rewritten for older devices and Safari gets the `-webkit-` prefixes it needs.

## How it was tested

- **Engines:** current Chromium, a real Chromium 92 build from 2021, and WebKit 2.52 (Safari's engine) through WebDriver.
- **Every screen** (48 shop screens, 9 supplier portal screens, 3 sign-in screens) at phone 360 and 390, tablet portrait 800, tablet landscape 1280, iPad 1180, laptop 1366, desktop 1920 and 2560. Each check looks for crashes, script errors, blank screens, sideways scrolling, content cut off at the edge, names squeezed into "…", and tap targets that are too small on touch screens.
- **Budget devices:** the processor slowed to one sixth (a cheap Android tablet) and slow 3G.

## Results (after fixes)

| Check | Result |
|---|---|
| Current Chrome, 8 screen sizes, 480 checks | Pass |
| Chrome 92 (2021), 171 checks | Pass |
| Safari engine, 144 checks | Pass |
| Budget tablet (CPU ÷6), Wi-Fi | Till ready in about 1 second |
| Budget tablet on slow 3G, first visit | Till ready in about 4 seconds; after that it opens from the offline copy |

## Fixed in this run

1. The app was compiled for 2022+ browsers only; it now targets the list above (older iPads and Android tablets).
2. Frosted-glass panels were missing on iPads (Safari needs `-webkit-backdrop-filter`).
3. Old Firefox ignored a whole CSS rule because of one `:has()` selector.
4. Money could show US style ("R 8,420.00") on devices without South African number data: now always "R 8 420,00".
5. Member statements, invoices and purchase orders pushed the page sideways on phones: wide tables now slide inside the sheet.
6. Selected category chips were white on white (invisible).
7. Branch names in the Owner HQ leaderboard were cut to 3 letters on 1366 laptops.
8. Stock movement product names were cut off on 1280 counter tablets (side panel now moves below).
9. Purchase order list squeezed supplier names on iPads.
10. Empty-state pictures pushed their text sideways; support inbox rows squeezed titles on phones; member search box was cramped on small phones.
11. Older Chrome showed thick grey scrollbars in the menu.
12. Small text links got bigger tap areas on touch screens.
13. App start is 43% smaller: rarely used screens (Console, reports, market, supplier portal, import, billing) and the QR tools load when first opened. The offline copy still holds every screen.
14. Hardware page and pairing errors now give the right advice per device (iPad, Android, PC) instead of "use Chrome".
