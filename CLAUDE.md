# StoreOwl Wholesale

Invoicing and back office for wholesalers that sell to gas stations and convenience stores. A separate app from
StoreOwl Back Office (repo `moizpirani/shift-close-app`), with the same look. Build plan = claude.ai Project
"StoreOwl Wholesale Invoicing", doc `claude/build-plan-phases.md` (re-ordered 2026-11-26: Release 1 = Phases 0–9 — 2 Counter, 3 Payments, 4 Inventory & Receiving,
5 Store ordering app, 6 State Rules, 7 Monthly reports incl. MSA, 8 Send to store, 9 QuickBooks export).

## Working with Moiz (same rules as StoreOwl)
- He isn't technical: plain words, ideas with a clear Yes/No recommendation. Show pictures before building or releasing.
- Say plainly when a request won't fit how wholesalers actually work, and why.
- Never name another software company's product in screens, code, comments, tests or commits; never copy their screens.
- **Release words:** "Put it on test" = push to `test` → test-wholesale.storeowl.app. "Make it live" = push to `main`.
  Anything else = ask which. Until the first wholesaler, both use the test database.
- StoreOwl never keeps tax rates: each state gives a *structure*; the wholesaler types in their own rates.
- Setup starts with "Which state are you in?" + "Do you also sell in other states?"; only those states ever show.

## Design rules (every screen)
Navy #0F1B2D side menu / table headers, page #F6F7F9, white cards, lines #E3E6EB; amber #F2A900 = the ONE main button,
last on the right; other buttons white with a grey outline; teal = ✓, orange = needs you, red = failed. Public Sans,
tabular digits. No long pages (tabs instead), no long help sentences, one home per thing, the sticky "Not saved yet"
bar for forms. **Typing never redraws the page.** Every button / input / select / summary gets `data-guide="<area>-<screen>-<thing>"`
(names never change once given); `tests/ui.test.js` fails without them.

## Code
- Vite single-page app: `src/app.js` (sign in, setup, menu, Home, Settings), `src/catalog.js` (Items, Customers, Settings → Price levels · License rules), `src/rules.js` (pure rules: license states, licenses needed per state, item / customer checks), `src/demo.js` (made-up data for pictures only), `src/db.js` (the only door to the database + a pretend backend
  `makeFake` for tests and pictures), `src/states.js`, `src/owl.js` (copied from StoreOwl), `src/styles.css`.
- Database: Supabase project **`twedblbvzdmlhtmnysgo` "StoreOwl Wholesale (Test)"** (us-east-1). `supabase/schema.sql`
  is the whole database, safe to re-run. Tables are locked; everything goes through security-definer functions
  that check `_need(company, role)` (owner > manager > staff). Every change is written to `change_log`.
- Tests: `npm test` (node --test; jsdom for screens, PGlite runs schema.sql for the database). Run before every push.
- Pictures: `VITE_FAKE=1 npx vite` runs on the pretend database; add `VITE_FAKE_DEMO=1 VITE_FAKE_USER=moiz@example.com` for made-up items and customers (never set VITE_FAKE in Vercel).

## Where things stand
- **Phase 0 (built 2026-11-26, pictures shown, not deployed yet):** email-code sign in (6 boxes that fill from the
  text), company setup (1 Your company · 2 Your states with neighbours offered first), side menu (unbuilt pages say
  which phase brings them), Home, Settings → Company · States (owners) · People (invite by email; the invite turns
  into a membership at first sign-in; the last owner can't step down) · History. Schema applied to the test database
  as migration `phase0_companies_people_states_2026_11_26`.
- **On test (2026-11-26, Moiz: "Put it on test"):** Vercel project `storeowl-wholesale` (prj_CVUZAdoMViGTBZ4v98jVRbzoAaLG,
  team moiz-pirani), linked to this repo; env `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (publishable key) = the
  test database on Production + Preview; Vercel sign-in off. Branch `test` → domain test-wholesale.storeowl.app (needs
  Cloudflare DNS `CNAME test-wholesale → cname.vercel-dns.com`, DNS only, added by Moiz) and
  storeowl-wholesale-git-test-moiz-pirani.vercel.app. Custom SMTP set by Moiz. Site URL = the git-test vercel.app
  link; Redirect URLs = it and test-wholesale.storeowl.app, each with `/**`. Not done: wholesale.storeowl.app for `main`.
- **Supabase Auth checklist for EVERY new Wholesale database (2026-11-26, Moiz: "let's not make the same mistakes"):**
  BOTH email templates **Confirm signup** (first sign-in of a new email) AND **Magic Link** must show `{{ .Token }}`
  (the screen asks for a 6-digit code; Confirm signup was missed first, so a new email got a link); Site URL = the
  app address with no `/**`; Redirect URLs = each address + `/**`; custom SMTP. Checking means signing in with an
  email that has never signed in before. **Email OTP Length = 6** (Sign In / Providers → Email; Supabase's
  default is now 8 and the screen has 6 boxes).
- **Phase 1, part 1 (built 2026-11-26, Moiz approved the pictures, then "yes build it"; ON TEST since 2026-11-26, branch `test`; not on `main`):** migration
  `phase1_items_customers_levels_2026_11_26` on the test database (every company got L1–L3).
  - **Price levels have private names** (Settings → Price levels, 1–6, default for new customers; a level with customers can't be
    taken off). **Never shown at a glance on a customer's page** (wholesalers open it in front of customers): only "Price level ••• Show",
    which shows it for 5 seconds. The Customers list has no level column, only a level filter.
  - **Items:** list (search by name / UPC / item #, Needs you = no UPC / no cost / price missing / below cost, category), item panel on the
    right: details, category (vapor asks ml, OTP / snuff / pouches / cigars ask ounces), "Counted in" = the smallest unit (stock is counted
    in it), sizes (name, holds N units, UPC unique per company, cost, a price per level). Staff see no costs and can't change items.
  - **Customers:** list → full customer page (Overview · Details · Licenses · Prices · Notes · History). Licenses: resale certificate,
    state location number, tobacco, vapor, hemp, beer, with expiry and "copy on file". **Tobacco license ended or missing = tobacco
    stopped** — REPLACED 2026-11-26 by part 4 below (nothing ever stops a sale now).
    Owes / past due / buys a week show $0 until invoices (Phase 2) and payments (Phase 3).
- **Phase 1, part 2 = Bring in from your old system (built 2026-11-26, Moiz said "Yes"; database migration
  `phase1_import_and_starting_balances_2026_11_26` on the test database; ON TEST since 2026-11-26, branch `test`; not on `main` live):**
  `src/importer.js` (pure: CSV / Excel reading, heading row found, column guessing incl. price levels by name, UPC from Excel's
  scientific notation refused, 11-digit UPC fixed only when the check digit then works, dates, terms, levels, carton / roll sizes;
  `buildItems` / `buildCustomers` → good / bad (left out with the reason) / skip (already in StoreOwl: same UPC, or same name + store #);
  customers also `balance` and `outBal` = balances on rows left out). `src/importui.js` = the 4-step page (Upload · Match columns ·
  Check · Bring it in) opened from Items / Customers "Bring in" (`it-import` / `cu-import`): the Check step asks what the old system says
  customers owe and says "Balances match to the cent" or "Off by $X" (and when the gap = the rows left out, says so); rows go in batches
  of 500; every import can be taken back (two taps; deletes what it added). Database: `customers.opening` = the starting balance (what
  they owe until Phase 3 payments; owners only can change it, `_opening_put`), `imports` table, `items/customers.import_id`,
  `import_start` / `import_items` / `import_customers` / `import_finish` / `imports_list` / `import_undo` (managers+, ≤1000 rows a call).
- **Phase 1, part 3 = license copies (built 2026-11-26, Moiz approved the pictures, then "yes build and put it on test";
  migration `phase1_license_copies_2026_11_26` on the test database; ON TEST since 2026-11-26, branch `test`):** Customers → a customer →
  Licenses: each row's Copy cell = **Add copy** (photo or PDF, ≤10 MB; photos shrunk to ≤1600 px JPEG on the device) or a small picture of
  the current copy; tapping it opens the side window `#lc-pan` (full copy, number + end date boxes with Save, Added by / when, Open full size,
  Remove two taps, Replace with a new copy, **Copies on file** = every copy, the current one showing the license as it is now, older ones
  the number / end date they were added with). Managers+ add / remove; staff look. Files: private storage bucket `licenses`, path
  `<company>/<customer>/<kind>-<time>-<rand>.<ext>`, storage rules `license copies add` (managers+) / `license copies look` (members) via
  `copy_path_ok(name, min)`; the app shows each with a signed link good for an hour (`withUrls` in src/db.js). Table `license_copies`
  (never deleted, `removed_at`), `copy_add` (path must be under that company / customer, photo or PDF only), `copy_remove`,
  `customer_get` returns `copies`. The simpler import (no Match columns page) is on branch `import-simple`, not on test (Moiz: leave it).
- **Phase 1, part 4 = licenses the wholesaler picks per state; warnings only (built 2026-11-26, Moiz: "Let the wholesaler decide which
  licenses he needs ... complete authority ... make this change and build it"; migration `phase1_license_rules_per_state_2026_11_26`
  on the test database; ON TEST since 2026-11-26):** Settings → License rules = **Licenses you need to sell**, one box per state the
  company sells in, 6 checkboxes (resale, location number, tobacco, vapor, hemp, beer; each says what it covers: every sale / the item
  categories in `LIC_COVERS`), "Use the suggested list"; **When a needed license is missing or ended** = Only warn me (default) · Ask for a
  manager's OK; Remind me. Suggested lists (`suggestedLic` in src/rules.js): **TN = resale + location + hemp** (Tennessee doesn't license
  stores to sell tobacco or vapor, 2026; hemp stores need a TABC retail license); every other state = resale + tobacco until researched.
  Settings: `lic_mode` ('warn' | 'ask'), `lic_need` ({state: [kinds]}); `tobacco_stop` is gone. A customer falls under their store's state,
  else the home state; tobacco / vapor only if they buy tobacco; missing hemp / beer licenses only warn at sale (`saleWarnings`), not on the page.
  **Nothing stops a sale** (Moiz: the wholesaler always has the final say; the app never blocks an order). Customer page: orange bar
  `#cu-licbar` (what's missing or ended, "You can still sell to them", **Email the store** = mailto with the request, **Upload now** = add a copy,
  then the Licenses tab opens with the copy panel); Licenses tab lists needed ones first with what they cover, others say "Not needed";
  Prices tab says "<license> ended … · you'll be warned". All license issues are orange. Still to come: the Counter's "Sell anyway" box with a
  reason, written to History (Phase 2), license reminder emails to stores (needs a sender).
- **Phase 1, part 5 = item photos (built 2026-11-26, Moiz approved the pictures, then "yes"; migration `phase1_item_photos_2026_11_26`
  on the test database; ON TEST since 2026-11-26, Moiz: "put it on test"):**
  one photo per item (sizes share it), shrunk to ≤ 800 px JPEG on the device (`readCopy(file, 800, true)`), PUBLIC bucket `item-photos`
  `<company>/<item>-<time>.jpg` (product photos aren't private; invoices and the store app show them), `items.photo`, `item_photo_set`
  (managers+, path must be under that company / item, '' takes it off; logged), `photo_url` added in src/db.js. Items list: 40 px photo
  or a dashed "+", **No photo** filter (a missing photo is NOT "Needs you"). Item panel: photo at the top of Details — Take a photo
  (phone camera) / Pick a photo, or Take or pick a new photo / Remove photo (two taps); a new item keeps the photo until it's saved.
  **Add photos** (`#it-photos`): pick or drop many photos; a file named with any size's UPC (leading zeros or the check digit may be
  missing, `upcSame`) or the item # matches by itself (`photoMatch`), others get "Pick the item"; Save N photos (last one wins for one item).
- **Phase 1, part 6 = quantity breaks (built 2026-11-26, Moiz approved the pictures, then "yes build it and put it to test"; migration
  `phase1_quantity_breaks_2026_11_26` on the test database; ON TEST since 2026-11-26, Moiz: "ok go ahead"):** per size `item_sizes.breaks` = [{min, off}] (buys at least `min` → `off` dollars off each, at
  EVERY price level — Moiz chose "$ off each", not a price per level), `items.break_group` (items with the same group name count together,
  e.g. any Seneca cartons). Checked in `breaksCheck` (rules.js) and `_breaks_clean` (database): whole number ≥ 2, amount off > 0, no
  quantity twice, more bought takes off at least as much, never more than the price. Item panel: **Quantity breaks** under Sizes and
  prices (size, buys at least, off each, the price for each level updating while typing, + Add a break), **Count together with** (a group
  name with the existing ones offered; the hint says how many items count). Customer Prices tab: "5+ $33.90 · 10+ $33.60" under their
  price. `breakOff` / `breakPrice` are ready for the Counter (Phase 2), which applies them. Still to check in Phase 6: a break must not
  take a cigarette below a state's minimum price.
- **Phase 2, piece 1 = the Counter (built 2026-11-27, Moiz approved the pictures, then "yes build it and put it on test"; migration
  `phase2_counter_sales_barcodes_2026_11_27` on the test database; ON TEST since 2026-11-27):** `src/counter.js`. Counter main screen = big
  **New sale**, Resume a suspended sale (count), Find an invoice (Orders tile comes with Phase 5, statements with piece 3). **Privacy:** no recent
  customers; search shows name · store # · city only and nothing until you type; Owes / Credit left behind "••• Show" (5 s); the screen clears
  after a sale. Scan → the Ordered box is focused with 1 selected → type, Enter → back to scanning; same item again = +1; Shipped follows
  Ordered unless changed ("N short"); name search under the scan box (arrows / Enter); lines grouped by category with subtotals; size toggle;
  breaks applied (`priceSale`). **Unknown barcode** → logged (`upc_unknown_scan`), orange note, pick by name (records "sold as") →
  Items → **Barcodes to add** (`#it-bc`, managers+, add to a size with no UPC or ignore). Buttons: **Suspend** (finish by closing; a past-due
  one shows on Review, never posts by itself) · **Send for review** (reason chips + note) · **Complete sale** (Charge to account only, no due
  date) · Clear / Cancel sale (two taps) · Repeat last order. Licenses per `lic_mode`: warn = orange box + "Why sell anyway?" (required, saved
  as `sales.lic_reason` and in History); ask = staff must Send for review; **off** = owners only ("Don’t warn at the Counter"), nothing at the
  Counter, the customer page / Home still show it. **Review** menu item (managers+, badge) = sales sent for review + past-due suspends; opening
  one lets a manager fix and complete it, dated the day it was sent. **Invoices** = a simple list (search by #, customer, date) with a lines
  panel; printing / emailing = piece 3. Database: `sales` (suspended | review | posted | cancelled; prices worked out on the server by
  `_sale_price`, same as `priceSale`), `companies.next_invoice` (from 1001), `sale_save` (suspend | review | complete | cancel), `sales_list`,
  `sale_last`, `unknown_upcs` + `upc_unknown_*`; owes = opening + posted invoices. Still to come: printing (piece 3), returns (piece 4),
  suspend time limit / hide balances settings.
- **Phase 2, piece 3 = print + email + EDI (built 2026-11-27, Moiz: "go" after the pictures; ON TEST since 2026-11-26, Moiz: "put it on test";
  migration `phase2_print_email_edi_2026_11_27` on the test database; Vercel env SMTP_HOST / PORT / USER (= the Back Office's sender
  account moiz@storeowl.app) + MAIL_FROM invoices@storeowl.app + SMTP_PASS (added by Moiz); invoices@ alias + Send mail as done by Moiz):** `src/invoice.js` (pure, shared with the website):
  `invModel` (one model for print / PDF / email), `invoiceHtml` + `PRINT_CSS` (Letter; classes all start `iv-` so app CSS can't clash),
  `invoicePdf` (copied PDF maker `src/pdf.js`; more pages when long), `barcodeSvg` (real UPC-A; a wrong check digit = no barcode),
  **EDI = Moiz's "just like Hackney": the fixed-width A / B lines StoreOwl Back Office's `parseUcs` reads** (checked against that reader):
  A = customer # (6) + invoice # (10) + MMDDYY + ±total cents (9) + customer #; B = the SINGLE pack's UPC without check digit (11, blank
  when there is none — never the carton's) + name (24) + item # (7 digits; a steady made-up one when theirs isn't 1–7 digits, never 99…)
  + case cost cents (6) + "01" + packs in the case (6) + ±cases (4) + "00000001"; no C lines yet (no taxes / fees). Customer # =
  `customers.acct_no`, else a digits-only store #. `ediProblems`: no customer # / too long blocks; no pack barcode only warns. File
  `LOC <acct> <MMDDYY> <inv>.txt`, subject "<company> Invoices <acct>". The spreadsheet (pack barcode, packs, pack cost) is a download
  only (a .csv in the email could look like an unknown file to a store's back office). `src/invui.js`: after Complete sale "Send it" =
  Print (copies) · Email the invoice (PDF to the customer's email) · Email the EDI file (to `edi_email`, problems in orange) → "Send and
  start next sale"; ticks start from the customer's `gets` else Settings → Invoices `after`. Invoices panel: the same ticks + Send / Send
  again, Download PDF · EDI file · Spreadsheet, "What went out" (`sales.sends`). Settings → **Invoices** tab (license numbers, MSA ID,
  photos / barcodes / what the store owes / signature / tax paid line + its words, footer, after a sale, copies; sticky bar).
  Customer → Details: Customer # for EDI, EDI email, "After a sale they get" (Same as Settings / Yes / No). Items: **No single-pack
  barcode** = Needs you (`singleUpc`: the size with n = 1). Database: `customers.edi_email / acct_no / gets`, `sales.sends`,
  `_sale_price` lines carry `item_no` + `single_upc`, `invoice_data`, `sale_sent`, `company_settings_set` takes `inv`. Website:
  **`api/send.js`** (POST with the person's token; runs `invoice_data` / `sale_sent` as them; nodemailer; From "<company>"
  <invoices@storeowl.app>, Reply-To = company email); vercel.json no longer rewrites `/api/`. **To go on test:** run the schema section
  on the test database; Vercel env `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (MAIL_FROM optional); invoices@storeowl.app as
  a Google Workspace alias + "Send mail as" on the SMTP account. Tests: `invoice`, `ui-invoice`.
- **Licenses off the Counter for employees (built 2026-11-26, Moiz: "employees don't need to see that", approved the pictures, then
  "put it on test"; no database change; ON TEST since 2026-11-26):** the Counter's orange license box and "Why sell anyway?" are gone for
  everyone. Employees see nothing about licenses; owners / managers get only the chip `#ct-lic` "Licenses: N to fix ›" (guide
  `counter-sale-licenses`) that opens the customer's Licenses tab (`X.openCust(id, 'licenses')`). Every suspend / review / complete sends
  `lic_reason` = "Sold with: <problems>" by itself (`licAuto`), so History still records it. Settings → License rules lost the
  warn / ask / off choice (one line instead; `lic_mode` is no longer sent; the database still accepts it). Home: "Needs you" card
  (managers+, `home-needs-licenses`) → Customers filter **Licenses to fix** (`S.f = 'lic'`, `licProblems`; `A.cuF` when Customers wasn't
  opened yet). Also fixed: the `.bx` input style squashed the Home boxes (now `input.bx, select.bx`). Pictures only: `VITE_FAKE_ROLE=staff`
  makes the demo's member staff.
- **Phase 2, piece 4 = returns, credit memos and void (built 2026-11-27, Moiz approved the pictures, then "put it on test"; migration
  `phase2_returns_credits_void_2026_11_27` on the test database; ON TEST since 2026-11-26):** Counter home tile **Return or credit**
  (`ct-credit`, `S.mode='credit'`): pick the store, scan what came back, Came back box (`data-ctcq`), Why (`data-ctwy`, `CREDIT_WHY` damaged /
  expired / wrong / notordered / other, required), priced at what the store last paid for that size (`credit_prices` → `_last_paid`, posted
  invoices only), else their level price; **+ Credit without an item** (`ct-other`, desc `data-ctod` + amount `data-ctoa`, `other:true`).
  Owners / managers Complete credit → Post credit; staff only Send for review; a credit can't be suspended. A credit = `sales.kind 'credit'`,
  lines and total minus, same number series, lowers owes; prints "CREDIT MEMO" with Came back / Why columns, EDI with minus quantities and
  total, email says "credit memo". `priceCredit` / `creditCheck` (rules.js) = `_credit_price` (database). **Void** (managers+, posted only,
  reason required): Invoices panel "Void this invoice…" (`iv-void` → `iv-vwhy`, `iv-vyes`) → `sale_void`: status 'void', `void_at / _by / _why`,
  kept, crossed out with a red Void tag, no longer counts in owes; prints with a VOID banner. `sales_list('posted')` includes void;
  `sale_last` invoices only. `dollars(v)` (rules.js) = −$78.40 for minus amounts. Tests: `credits`, `ui-credit`.
- **Customer → Invoices & payments tab (built 2026-11-27, Moiz approved the pictures, then "put it on test"; migration
  `customer_account_tab_2026_11_27` on the test database; ON TEST since 2026-11-26):** customer page tab `account` (after Overview,
  `custAcctHtml` / `bindAcct`, state `A.cu.acc`): dates This month · Last month · Last 90 days · This year · Custom (`data-acpre`, custom =
  `ac-from` / `ac-to` date boxes, change only); boxes Owed before · Invoices · Credit memos (+ "N void not counted") · Payments ("Come with
  Payments", Phase 3) · Owes at the end; chips All / Invoices / Credit memos / Voids (`data-ack`), Find an invoice # (`ac-q`, filters rows in
  place, never redraws); table oldest first with a starting row and a running "They owe"; voids crossed out with who / why, not counted. A row
  (`data-acopen`) opens it on the Invoices page (`X.openInvoice` → `A.ivWant`). Database `customer_account(company, customer, from, to)`
  (staff+, ≤ 2 years) = {before = opening + posted before from, opening, rows}. Payments join this list in Phase 3. Tests: `credits`, `ui-credit`.
- **Phase 3, part 1 = payments, store credit, post-dated checks, deposit, statements + optional terms (built 2026-11-27, Moiz:
  "yes to payments", "make the term optional", then "put it on test"; migration `phase3_payments_statements_optional_terms_2026_11_27`
  on the test database; ON TEST since 2026-11-27):** `src/payments.js` = the Take a payment window (customer, how they paid, check # /
  date, amount, Pays these oldest first, use store credit; from the Counter "Paid now" after Complete sale) and the Payments page (list ·
  Post-dated checks · Deposit day, void with a reason, managers+). A check dated later than today is held: pays nothing until Deposited on
  or after its date. Money left over = store credit; credit memos can pay invoices. Owes = starting balance + posted invoices and credits −
  posted payments; aging by due date = invoice date + terms days. Database: `payments`, `pay_applies` (from a payment or credit memo, to an
  invoice or the starting balance), `_applies_live`, `_open_items`, `customer_open`, `payment_save` / `_deposit` / `_void`, `payments_list`,
  `customer_account` now lists payments, `statement_sent`. Statements (`src/statement.js`): customer → Invoices & payments → Statement
  (print / PDF / email through `api/send.js` `{statement}`). **Terms are optional:** `terms = ''` = No terms (the form's first choice and
  the default; import leaves missing terms blank), due on the invoice date, nothing about terms on invoices / statements / emails.
  Tests: `payments`, `ui-payments`.
- **Phase 3, part 2 = bank deposits (built 2026-11-27, Moiz approved the pictures, then "build it this way and put it on test";
  migration `phase3_bank_deposits_2026_11_27` on the test database; ON TEST since 2026-11-27):** Payments tabs Payments · Post-dated checks ·
  **Take to the bank** (count) · **Deposits**. Every cash / check payment waits for the bank (`_bank_ok`: not in a deposit, posted, or a
  post-dated check whose date has come) until it's in a deposit. Take to the bank (`bank_todo`): ticks (all on; totals change in place),
  2+ days orange, Deposit date, Print the list, amber **Make deposit** (`deposit_make`, staff+) → Deposit #1001… (cash, checks, total), which
  counts a post-dated check (`held_ids`, put back to waiting on undo). Deposits (`deposits_list`): dates, boxes Deposited / Waiting for the
  bank / Checks came back, side panel (checks, cash by store, bank receipt # saved on change, Print slip, managers: Undo deposit (two taps,
  not after a check came back) and **It's on the statement ✓** = confirmed / "Not confirmed after all") via `deposit_set`. A payment shows
  Bank · Deposit #N (opens it) / Not deposited yet / reaches the bank by itself (card, bank transfer). A check in a deposit has **Check came
  back…** (`payment_returned`, managers: void + `bounced`, owed again, deposit shows "A check came back" and the amount less); a payment in a
  deposit can't be voided by hand (undo the deposit first). The old "Deposited" button on post-dated checks is gone (`payment_deposit` stays
  in the database, unused). Home "Needs you" (managers+): "$X in cash and checks not deposited · oldest N days" → Take to the bank
  (`home-needs-bank`). Demo data has payments and a confirmed deposit. Tests: `deposits`, `ui-payments`.
- **Phase 3, part 3 = Who owes me, email statements, monthly statements, payment receipts (built 2026-11-27, Moiz approved the 4 pictures,
  then "yes build them this way and put it on test"; migration `phase3_statements_receipts_owes_2026_11_27` on the test database; ON TEST since 2026-11-27):**
  Payments' first tab = **Who owes me** (`owes_list`): boxes Stores owe you · Not due yet · 1–30 · 31–60 · 61+, filters Owes something / Past due /
  Store credit / All stores (`data-owf`), Find a store (in place), Export (CSV), Print, **Email statements…** (managers): window `A.sw` (Last month /
  This month so far / Custom, Send to owe | all, "N statements will go out · $X" from `stmt_batch`, stores with no email + Print those N, Send me a
  copy = bcc to the company email) → `/api/send {statements}`. A row opens the store's Invoices & payments. **Receipts** (`src/receipt.js`, pure):
  after Save payment, the store's `gets.receipt` (customer Details "Payment receipt") else Settings `rcpt.after` (ask | print | email | both | none;
  default ask): ask = window `A.rcpt` (Print / Email ticks, Skip, amber button), print / email / both = done by itself, none = nothing. Emailed as a
  PDF through `/api/send {receipt}` (`payment_receipt` / `receipt_sent`, logged on `payments.sends`); the payment panel has Print receipt / Email
  receipt. **Settings → Statements & receipts** (`pay.setHtml`): monthly statements by themselves (owners only: on, day 1/2/3/5, who, copy, note on
  every statement, "Next: … · last sent …") + receipts choice; sticky Not saved yet bar. **The monthly run:** pg_cron job `storeowl-statements`
  (13:00 UTC = 8 AM Eastern) → pg_net POST `{job:'statements', key}` to `job_keys.url` + `/api/send`; the website hands the key back to
  `stmt_auto_due(key)` (claims each company once a month, last month's dates) and reports with `stmt_auto_done` (History lines by
  "StoreOwl (monthly statements)", `stmt.lastrun`). The key lives only in `job_keys` (no one can read it). **On a new database: set
  `job_keys.url` to that app's address** (test = the git-test vercel.app link). `vercel.json` gives `api/send.js` 60 s. Tests: `statements`,
  `payments` (receipt), `ui-payments`.
- **Phase 4, parts 1–3 (built 2026-11-27; Moiz approved the pictures and said "start building"; ON TEST since 2026-11-27, Moiz: "put it on test"; migration `phase4_sells_barcodes_receiving_stock_2026_11_27` on the test database;
  database sections "Phase 4, part 1" and "part 2" at the end of schema.sql):**
  - **"You sell it" per size** (`item_sizes.sells`, default true; Moiz: the wholesaler only cares about the carton, the pack is there for the
    EDI file). A size with sells = false: no cost / price needed (`itemIssues` skips it), never a Counter size button (`sellSizes`), never
    sold (`_sale_price` refuses it), never a receiving unit; scanning its barcode = the item's main size you sell (`scanSize` → `pack: true`,
    Counter note "You scanned the pack barcode · 1 carton was added"). EDI still sends it (`single_upc` = the n = 1 size's barcode).
    At least one size must be sold. Demo packs / cans are sells = false.
  - **More than one barcode per size** (Moiz: yes): table `size_upcs` (company, upc unique, size); `_upc_owner` checks a barcode against
    main and extra barcodes; item panel "+ Another barcode" (`data-zu`, `data-zuadd`, `data-zurm`); `findUpc` / `sizeUpcs` match both;
    Barcodes to add can add to a size that already has one (becomes an extra barcode).
  - **Stock page** (`src/stock.js`, menu after Items): tabs Receive · Stock · Counts (coming next) · Suppliers. Receive = five ways in;
    only **Type it in** works now (photo / email / supplier file / scan say "Coming next"). Type it in: supplier first (search, + New
    supplier — anyone), invoice #, date, invoice total; one search box (barcode with or without zeros / check digit, name words, item #,
    their item #); a line = {size_id (a size you sell), unit, per (Case = 10 cartons), qty, cost of one unit, their_no}; the unit and last
    cost learned from that supplier fill in (`supplier_items`); "Case of …" makes a supplier unit; ▲/▼ cost change shown to managers+;
    totals must match the typed invoice total (`recvCheck`) before **Receive**; **Save for later** (drafts on the Receive tab).
    Unknown barcode: managers get a side panel **New item** (item_put, no prices) / **Link to an item I have** (adds the barcode, a size
    with one gets a second barcode); staff are told to ask a manager.
  - **Who changes costs** (Moiz: anyone can receive; only OWNERS change costs and prices): owner's Receive with cost changes opens the
    costs window (Add the same amount · Keep the same margin · Don't change my prices) → `receiving_save` with `prices`; anyone else's
    Receive puts stock in and sets `costs = 'waiting'` → owner's **Costs to check** list on the Receive tab (`receiving_costs`, also
    "Don't change the costs either" = kept). `recvCosts` / `_recv_costs`: new cost per smallest unit × each sold size's n; `movePrice`.
  - **Stock** = `stock_moves` (smallest unit): receive +, posted invoice −, credit for wrong / not-ordered + (damaged / expired don't go
    back), void reverses, undo receive (managers, `receiving_undo`) −. Triggers `sales_stock` / `sales_stock_ins` on `sales`. Stock tab:
    On the shelf · Set aside (suspended + review sales) · Can sell, filters All / Out / Count these (below zero). Stock starts at 0, so
    items sold before receiving go below zero until Counts (next part) set the starting stock.
  - Tests: `db-stock`, `ui-stock`. Still to come in Phase 4: ~~Counts~~ (built, below), photo / PDF reading, forwarded emails, supplier
    files (save each line's single UPC + units a case onto the item, sells = false — Moiz Nov 27), scan the boxes, Home "Needs you"
    for costs to check, kept back (safety buffer). Later test only: box barcode on an EDI line when there's no single barcode.
- **Phase 4, part 4 = Counts (built 2026-11-29, Moiz approved the 3 pictures, then "yes"; ON TEST since 2026-11-29, Moiz: "yes" to putting it
  on test; migration `phase4_counts_2026_11_29` on the test database = schema.sql section "Phase 4, part 3"):** `src/counts.js` (Stock → Counts, hooked from
  `src/stock.js`: `S.cn` = counting screen, `S.ck` = check screen, `S.cs` = category window). Start: **Starting count** (everything; "Do this
  first" until one is saved) · **A shelf or category** (category + optional shelf note) · **Count these** (items below zero) · **One item**.
  **Anyone counts, blind** (no "was" reaches staff or the counting screen); scan / search → one box per size you sell, biggest first
  (`countSizes`, Cases + Cartons, the pack you don't sell gets none) → total in the smallest unit (`countTotal`, shown by `countShow`);
  counting the same item again = "Counted already … This spot adds to it" (or "Type the whole count instead"); Pause; Done counting →
  Send it. **Managers / owners check:** StoreOwl said · Counted · Off by · At cost, filters Off / All / Not counted, Recount per item →
  Send N back to recount (those lines cleared, `recount` shown orange on the phone), Throw it away, amber **Save the count** = stock
  move kind 'count' (qty − was) per item that was off. **"was" = on hand the moment the item is FIRST counted** (sales during the count
  don't throw it off). Items not counted stay as they are (even on the starting count). **Worth at cost** (`countWorth` = database):
  none on a starting count; leaves out items below zero and an item's **first count ever** (`count_lines.first`, Moiz's case: never
  counted → it's starting stock, not a gain). Database: `counts` (counting | check | done | cancelled), `count_lines`, `count_start` /
  `count_line` / `count_send` / `count_get` / `counts_list` (staff+), `count_finish(save | back)` (managers+), `count_cancel` (managers, or
  the starter while counting); History lines "count …". No camera scanning yet (a phone types or uses a Bluetooth scanner; camera comes with
  "scan the boxes"). Tests: `db-counts`, `ui-counts`.
- **Phase 4, part 5 = Kept back (built 2026-11-30, Moiz approved the pictures; ON TEST since 2026-11-30, Moiz: "put it on test"; migration `phase4_kept_back_2026_11_30` on the test database = schema.sql section "Phase 4, part 4"):**
  Moiz: it's a nice-to-have, so it's **off by default** and **only owners turn it on or off** (Settings → **Stock** tab, `stk.setHtml`,
  setting `keep_back` true/false in `company_settings_set`). When on: Stock → Stock gets a **Kept back** column (managers+ tap it → window
  `S.kb`, amount in the item's main size, saved in the smallest unit as `items.keep_back` via `keep_back_set`, managers+, logged "kept back
  changed") and **Keep back for a category…**. `stock_list`: can_sell = on hand − set aside − kept back (never below 0); when off, kept_back = 0
  and amounts stay saved. The Counter can still sell kept-back stock; only the ordering app (Phase 5) uses Can sell. Tests: `db-stock`, `ui-stock`.
- **Phase 5, parts 1–2 = the store ordering app (built 2026-11-30 / 12-01, Moiz approved the pictures, then "lets build it", "yes build it";
  ON TEST since 2026-11-30, Moiz: "Yes put it all on test" (parts 1–4); migrations `phase5_store_app_orders_2026_11_30` + `phase5_order_changes_rewards_2026_12_01` on the test database = schema.sql sections "Phase 5, part 1"–"part 4" (+ the newest `company_settings_set`). Stores can't sign in until Twilio is set up in Supabase Auth → Phone):**
  - **People at a store** = `store_people` (phone 10 digits, role owner | account | orders; the first person a wholesaler adds is the owner).
    Wholesaler: `store_people_list` / `store_person_put` / `store_person_remove` / `customer_app_set` (`customers.app` {on, approve, pickup,
    delivery, day}). Store side (signed in by phone; `_my_phone()` = jwt `phone`): `_store_me` checks the phone is on that store and the app is
    on; `app_accounts`, `app_catalog` (the store's level prices + breaks, stock tag in / low / out or exact counts per Settings → Stock `stock`
    {exact, low}), `app_order_send`, `app_orders` (orders-only people see their own), `app_people` / `app_person_put` / `app_person_remove`
    (store owner only, never another owner). `app_brand` (anon) = name / color / logo for the invite link page.
  - **App orders = sales with source 'app'**: ordered → held (approved; stock set aside) → ready (picked; short items) → posted (completed at
    the Counter with sale_save, which now accepts held / ready) · declined (reason) · backorder (trigger `_app_backorder` makes one from the
    shorts when it's completed). Flags (`_order_flags`): over credit limit, cash on delivery / pays in advance; license problems are worked out
    in the screens with `licProblems`. Never blocked. `orders_list(tab new|held|ready|back|done)`, `orders_counts`, `order_set(approve |
    decline | ready | unready | change)`. Order numbers A-1001… (`companies.next_order`). Settings `app` {color, logo} and `stock` are owners only.
  - **Office screens** (`src/orders.js`): menu **Orders** (badge = new), tabs To approve · Approved · Ready · Backorders · Done, side panel
    (flags, lines, store note, Approve / Approve anyway / Decline… / Picked · mark ready… / Open or Complete at the Counter / Not ready after
    all); customer tab **Ordering app** (people, + Invite by text, Change / Remove, turn the app off, approve every order, pick up, delivery +
    day); Counter tile **App orders to pick up**. The invite TEXT isn't sent yet (piece 4).
  - **Store app** = `order.html` → `src/ordermain.js` → `src/storeapp.js` + `src/storeapp.css` (own page; vercel.json sends /order to it;
    invite link `/order?w=<company id>`). Sign in by phone + 6 boxes (db `sendPhoneCode` / `verifyPhoneCode` = Supabase SMS OTP, needs
    Twilio set up in Supabase Auth → Phone — piece 4). Tabs Home (usual order = what they buy most in the last 10 orders, open orders,
    owes) · Shop (search by words or barcode, camera scan where the phone supports it, category chips, size buttons, stepper) · Cart
    (license note, pick up / delivery, totals cigarettes vs the rest, note, Send order) · Account (owes unless orders only, orders, people for
    the owner, licenses, sign out); order page (steps, short items, Order again, Call). Cart kept per store in localStorage (try/catch).
    Not yet: invoices / statements / tax reports in the app, license photo upload, Notify me, rewards (piece 3), pay in the app.
  - Pictures: `VITE_FAKE=1 VITE_FAKE_DEMO=1 VITE_FAKE_USER=moiz@example.com VITE_FAKE_PHONE=8659924410 npx vite` → /order.html (demo adds
    people and app orders). Fake helpers `_as(who)` / `sendPhoneCode` / `verifyPhoneCode` (code 123456). Tests: `db-app`, `ui-orders`, `ui-storeapp`.
  - **Part 3 (built 2026-12-01, Moiz: "yes build it all together"; schema section "Phase 5, part 3"):** pick up is always offered; delivery
    only when the store's `app.delivery` is on (database refuses otherwise). Store side: **Change order / Cancel order** while it's waiting for
    approval (`app_order_edit` — sets `app.store_edit` so it isn't shown as the wholesaler's change — / `app_order_cancel`); after approval only
    **Add items** (`app_order_add`): same order, `sales.added` [{size_id, qty, at, by}], Ready → back to Approved, a NEW flag → back to To approve;
    Settings → Stock `stock.no_adds` (owners, off by default) stops additions once Ready. Trigger `_app_changed` sets `changed_at` when the
    wholesaler changes lines (the app shows "<wholesaler> changed this order"). App order page: steps (Out for delivery / Delivered for delivery
    orders), "N added after approval", Open invoice once done; Account → **Invoices** (`app_invoices`: open / paid / past due, credits) → one
    invoice (`app_invoice`) with Download PDF (`invoicePdf`) and EDI file (`ediFile`). "Orders only" people can't see invoices. Office: Orders panel
    shows added lines (teal) and "The store added items after approval", delivery wording (Picked · out for delivery…, Delivered · complete at the
    Counter); Settings → Stock card **Ordering app** (exact counts, Show "Low" at N, Stop additions once Ready; owners). Edit / add use a separate
    list in the app (`A.edit`, the normal cart stays). Still to come: texts (Ready / Declined / Done), statements and tax reports in the app.
  - **Part 4 = Rewards (built 2026-12-01, Moiz: "yes start with rewards"; the wholesaler decides everything; schema section "Phase 5, part 4", on test):** `src/rewards.js` = Settings → **Rewards** (owners change, managers look): on/off (off by default), what stores get
    (`type` pct = % off · off = $ off each carton / box · level = a better price level · credit = money back as store credit on the 1st), goal
    (dollars / cartons / orders in the last 30 or 90 days), 1–5 levels {name, min, rate} with Stores now, categories left out (`cats_out`,
    cigarettes out by default for state minimum price laws), moving up (by itself / I approve) and down (after 1 grace month / right away), show
    in the app; Work out levels now. Settings key `rewards` (`_rewards_ok`, keeps `lastrun`). Customer Ordering app tab → Rewards card
    (lock at a level, leave out, Approve a pending move) = `customers.reward` via `customer_reward_set`. Prices: `_sale_price` 4-argument
    version takes the reward (`_reward_for(c)`; 3-argument = no reward); line `off` includes it, `rew` / `rew_name`; **never below cost**, never
    on left-out categories; JS `rewardFor` / `priceSale(..., rew)` match. Monthly: pg_cron `storeowl-rewards` 13:10 UTC → `rewards_auto()` →
    `_rewards_eval(company, 'month')` (credit type makes a credit memo); `rewards_run` (owner, 'now' includes today); `rewards_info`. App:
    Home rewards card (level, how much more to the next, grace), level-type prices (`rprice`), cart "You save $X with Gold rewards" under Total.
    Invoices show the reward name by the "was" price. Tests: `db-rewards`, `ui-rewards`.
- **Phase 6, part 1 = State rules, Tennessee first (built 2026-11-30, Moiz approved the pictures, then "yes"; ON TEST since 2026-11-30,
  Moiz: "yes put it on test"; migrations `phase6_state_rules_tn_2026_11_30` + `phase6_state_rules_items_app_settings_2026_11_30` on the test
  database = schema.sql section "Phase 6, part 1"):** `src/taxes.js` (pure) = `TAX_LAYOUTS` (TN: cig per
  pack of 20 · stamps; otp = cigars / otp / snuff % of what you paid · when received; vapor % of what you paid · when received; hemp $ per mg ·
  when sold; cart = inhalable hemp cartridges % more · when sold; pouches not taxed), `taxSetOf` (defaults; the old Settings → Invoices
  tax_line / tax_text carries over for the home state), `rateOn` (dated rates), `taxLines` / `lookIn` / `taxRows`, `shelfPrice` (store's
  lowest shelf price = what they paid + 15%), `lineChecks` (vapor not in TN directory, hemp brand not registered, cigarettes below cost for
  managers), `taxCheck`, `itemTax`. **The wholesaler types every rate** (none kept by StoreOwl). `src/staterules.js` = Settings → **State rules**
  (owners change, managers look; one chip per state the company sells in; table What you sell · How TN taxes it · Your rate · Paid when ·
  On the invoice (Included in the price / A line on each item / One total at the bottom); + A new rate from a date; On the invoice card = tax
  paid line + text (moved here from Settings → Invoices), shelf price; Checks card; sticky bar "Save Tennessee"). States without a layout say
  it comes after Tennessee (only the tax paid line). Settings `tax` = {ST: {rates: {k: [{rate, from}]}, show, paid {on, text}, shelf, checks}}
  via `company_settings_set` (`_tax_ok`). Items: `items.tax` {mg, cart, vapor_dir, hemp_reg} (`_item_tax`, item_put keeps it when not sent);
  item panel boxes for vapor (Tennessee vapor directory Listed / Not listed + the Jan 1, 2027 ban note) and hemp (mg, brand registered, vape
  cartridge) when the company sells in TN; Items filter **Vapor directory**. **Taxes on sales:** trigger `sales_a_tax` (runs before
  `sales_app_changed`) → `_sale_tax`: each line gets `taxes` [{k, a, incl}] + `tax_add`; total = lines + tax shown apart; never worked out
  again once posted / void. Tax "included" is only written down when paid at the sale (hemp) — TN cigarette / OTP / vapor tax is on what the
  wholesaler paid (stamps / receiving), for Phase 7's returns. Credits give the tax back. Counter: tax rows above the total (`#ct-taxes`; staff
  see "Tax is added when you save" when it needs costs), orange line notes from `lineChecks`; rewards now say "Gold rewards · $x off each"
  (was wrongly "Quantity break"). Invoice (HTML + PDF): tax rows at the bottom, "+ $x tax" per line for "A line on each item", "Lowest shelf
  price $x a pack", tax paid line on invoices with tobacco or vapor. App: warning on items, "Taxes are added on the invoice" when any tax is
  shown apart (`app_catalog` adds item `tax` and company `tax`). Fake db mirrors it (`taxIt`). Demo: TN rates typed, an Elf Bar listed in
  the directory. Still to come: EDI C lines for added tax (Phase 8), Kentucky / Virginia layouts, tax owed at receiving for the TOB 552
  (Phase 7), pack-of-25 cigarettes. Tests: `db-taxes`, `ui-staterules`.
- **Reports, round 1 = the Reports page + sales reports (built 2026-11-30, Moiz approved the pictures, then "Yes build reports page";
  ON TEST since 2026-11-30, Moiz: "put it on test"; migration `reports_part1_sales_2026_11_30` on the test database =
  schema.sql section "Reports, part 1"):** menu **Reports** is now
  owners / managers only (`mgr: true`). `src/reports.js` (pure) = `PRESETS` / `presetRange` / `compareRange` / `compareText` (This month vs the
  same days last month, a whole month vs the month before, others vs the days just before, or the same time last year), `summary`, `byStore`
  (tags: "Stopped ordering" = bought before, nothing now, last order 2+ weeks ago; "Buying less" = down 25%+ over a week or longer), `stopped`
  (stores with 2+ orders before, no order in 14 / 21 / 30 / 60 days, usual weekly buy over the 90 days before their last order), `byItem` (+ items
  that didn't sell), `byCategory` (share %), `byWho` (who completed it), `credits` (by reason / store / item + list), `voids`, `toCsv`, and the
  `REPORTS` list (groups Sales · Profit · Money owed · Stock · For your stores · State reports; not-built ones show "Coming next"; Who owes me →
  Payments, State reports → Compliance). Net sales = invoices + credit memos; void never counts. `src/reportsui.js` = the page: tiles, Find a
  report (in place), All / ★ Favorites (favorites kept in this browser, localStorage `storeowl-report-favorites`, default Sales summary · Stores
  that stopped ordering · Who owes me), each report = ‹ Reports, ☆, Print (`#printout`), Export to Excel (CSV, `A.lastCsv`), date bar + compare,
  boxes, filters, Find in place; a store row opens its Invoices & payments, a credit / void row opens the invoice. Database `report_sales(company,
  from, to)` (managers+, ≤ 3 years, posted + void with lines, no costs). Demo: ~4 months of made-up buying (Halls slows, Norris stops). Next
  rounds: Profit + Money owed, then Stock + a store's purchase history. Tests: `reports`.
- **Reports, round 2 = Profit + Money owed (built 2026-12-01, Moiz approved the pictures, then "build it"; ON TEST since 2026-12-01, Moiz:
  "put it on test"; migration `reports_part2_profit_money_owed_2026_12_01` on the test database = schema.sql section "Reports, part 2"):** **Costs are saved when a sale posts:** `sales.costs` = each line's
  size cost at that moment (by position; trigger `sales_cost` → `_sale_costs`, posted only, never changed later); `_sale_json` leaves `costs` out
  (staff never see them; fake `saleOut` too). Older invoices have no costs → today's cost, shown "Estimated". `report_profit(company, from, to)`
  (managers+; posted only; lines with cost, price, off, rew, rew_name, reason), `report_payers(company)` (managers+; owes, credit limit, past31 =
  31+ days late, oldest, pays_in = average days invoice → paid over the last 90 days by amount, last payment, checks that came back in 90 days),
  `margins_set(company, {category: %})` (owners only, settings `margins`). `src/reports.js`: `lineMoney` (damaged / expired credits lose the
  cost = "Lost on returns"; wrong / didn't order give the cost back), `profit(by item | store | cat)` (lines with no cost left out and counted;
  tags below cost / under your target / low margin = under half the overall), `priceCheck` (sizes you sell, each level vs cost now: Below cost ·
  Under your target · A break goes below cost — the picture's third tab "Price level below cost" became "A break goes below cost"), `breaksCost`
  (break = off − rew; rewards include "Rewards · …" credit memos; by break group / store / level), `payers` (slow = 30+ days or 10+ past terms),
  `paid` (posted only; by day / store / every payment; not deposited; post-dated checks; checks that came back). `src/reportsui.js`: the 6
  tiles are built; Price check has the targets card (owners type, Save targets `#rp-mgsave`, typing never redraws) and **Fix price ›** →
  `X.openItem` → `cat.openItemFrom`. Demo: Seneca breaks + group, Kool Blue below cost at L3, targets, returns, a check that came back, a
  post-dated check. Tests: `reports2`.
