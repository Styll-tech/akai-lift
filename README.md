# AKAI LIFT

Full-stack gym club, supplement shop, member portal, and operations admin panel built as a portfolio demo project (*not a real gym*).

> **Hosting Note:** On free hosting tiers (such as Render Free Web Services), the local SQLite database (`gym_data.db`) is stored on an ephemeral filesystem and **resets whenever the service sleeps, restarts, or redeploys**.

---

## Features

- **Main Club Landing & Supplement Shop (`index.html`)**
  - Training programs overview, interactive supplement & gear shop with category filters, product detail modal, and verified buyer reviews.
  - Slide-out shopping cart with live free-shipping progress bar (`₹1,999` threshold), automatic 10% combo bundle discounts, and coupon validation (`EVE10`, `FIRST200`, `PRO15`).
  - Membership tiers (Monthly / Annual) and free day-pass / inquiry form.
- **Authentication & Member Portal (`auth.html`, `profile.html`)**
  - Email signup/login plus optional Google Identity Services Sign-In (`GOOGLE_CLIENT_ID`).
  - Daily check-in streak tracker (IST timezone), workout logger, BMI & macro calculator, class booking schedule, trainer 1-on-1 consultations, order tracking, cancellation workflow, printable GST invoices, and PDF bill downloads.
- **Payout & Checkout (`checkout.html`)**
  - Supports both Shop Cart orders and Membership plan activations/upgrades with 18% GST split (`CGST 9%` + `SGST 9%`), demo card prefill (read-only sample card), UPI QR preview, wallet, and pay-at-desk modes.
- **Admin Console (`admin.html`, `/admin`)**
  - Role-protected Owner/Staff dashboard with KPI charts, Front-Desk Check-In, Shop Manager, Orders & GST Bills, Membership Records, Demo/Trial Users, Member & Streak management, Classes, Promo Codes, Inquiries, Support Tickets, Product Reviews, Website Live Editor, Excel (`.xlsx`) reports, and Activity Log.

---

## Tech Stack

- **Backend:** Python 3 standard library (`http.server.ThreadingHTTPServer`, `sqlite3`, `hashlib`, `hmac`) + `reportlab` (PDF bills) + `openpyxl` (Excel `.xlsx` exports).
- **Frontend:** Plain HTML5, CSS3, and Vanilla JavaScript (no frontend frameworks or build step).
- **Database:** SQLite (`gym_data.db`), auto-initialized on first startup.

---

## Running Locally

1. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```
2. **Start the server:**
   ```bash
   python server.py
   ```
3. **Set your local Admin password** (required before signing into `/admin` locally, minimum 12 characters):
   ```bash
   python set_admin_password.py
   ```
4. **Open in browser:**
   - Main Website: `http://127.0.0.1:8080/`
   - Admin Console: `http://127.0.0.1:8080/admin`

### Optional Environment Variables

| Variable | Purpose |
| --- | --- |
| `PORT` / `GYM_PORT` | HTTP listen port (defaults to `8080`) |
| `IRONFORGE_ADMIN_PASSWORD` | Initial Owner admin password (required when `RENDER` is set) |
| `GOOGLE_CLIENT_ID` | Enables Google Sign-In on `auth.html` |
