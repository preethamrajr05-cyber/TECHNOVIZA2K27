# TECHNOVIZA 2K27 — Registration Website

Official symposium registration website for **TECHNOVIZA 2K27: Where Ideas Meet Intelligence**  
Organized by the **Department of AIML, Shree Venkateshwara Hi-Tech Engineering College**

- **Date:** 29/01/2027 (Friday)
- **Venue:** College Auditorium (Lunch will be provided)
- **Last Date to Register:** 27/01/2027 (11:59 PM IST — enforced on both frontend and server)
- **Daily Limit:** **50 participants / day** (IST, resets automatically at midnight; 15-minute hold during checkout)
- **Registration Fee:** ₹300 per person
- **Payment Method:** **Cashfree Web Checkout (`cashfree.js` v3, Sandbox mode)**
- **Return URL:** `https://preethamrajr05-cyber.github.io/technoviza/payment.html`
- **Technical Events:**
  1. Paper Presentation
  2. Project Presentation
  3. Web Design
  4. Technical Quiz
- **Staff Coordinator:** Mathiyalagan — 80725 82882
- **Student Coordinator:** Rajesh A — 63805 15896

---

## 1. Create Cashfree Sandbox API Keys

1. Sign in to the [Cashfree Merchant Dashboard](https://merchant.cashfree.com/) and switch to **Sandbox / Test Mode**.
2. Go to **Developers → API Keys**.
3. Copy both:
   - **`App ID`**
   - **`Secret Key`** *(keep this private — NEVER put it in HTML/JS or GitHub!)*

---

## 2. Deploy the Google Apps Script Backend (`Code.gs`)

1. Open your Google Sheet and click **Extensions → Apps Script**.
2. Replace everything inside `Code.gs` with the contents of `Code.gs` from this folder and press **Ctrl + S**.
3. Click **Project Settings** (gear icon on the left) → scroll to **Script Properties** → click **Add script property** and add:
   - `CASHFREE_APP_ID` → your Cashfree Sandbox App ID
   - `CASHFREE_SECRET_KEY` → your Cashfree Sandbox Secret Key
   *(Click **Save script properties**.)*
4. Go back to **Editor**, select **`setup`** in the dropdown, and click **Run** once to grant permissions and create both Sheet tabs:
   - **`PendingOrders`** — stores every order as `"Unpaid"` with a 15-minute hold
   - **`Registrations`** — stores confirmed registrations as `"Verified"` (or `"Over limit"` if paid after an expired hold)
5. Click **Deploy → New deployment** (or **Manage deployments → Edit → New version**):
   - Type: **Web app**
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
6. Copy the **Web app URL** (ends with `/exec`) and paste it into `CONFIG.SCRIPT_URL` in `script.js`.

---

## 3. Set Up the Auto-Recheck Time Trigger

1. In Apps Script, click **Triggers** (clock icon on the left) → **+ Add Trigger**.
2. Set:
   - **Function:** `recheckUnpaidOrders`
   - **Event source:** `Time-driven`
   - **Type:** `Minutes timer` → `Every 5 minutes` (or `Every 15 minutes`)
3. Click **Save**.

---

## 4. Test Mode Flow

1. Open `https://preethamrajr05-cyber.github.io/technoviza/register.html` (after pushing to GitHub Pages).
2. Fill in details, pick events, optionally add team members, and click **Continue to Payment**.
3. Click **Pay with Cashfree** — Cashfree Sandbox checkout opens.
4. Complete the test payment; Cashfree redirects back to `https://preethamrajr05-cyber.github.io/technoviza/payment.html?order_id=...`.
5. `script.js` calls `verifyPayment` in `Code.gs`, which confirms `order_status === "PAID"` with the exact amount (`₹300 × participants`), writes **`Verified`** to **`Registrations`**, and shows the confirmation receipt.

When ready for live payments, switch `CASHFREE_API_BASE` in `Code.gs` to `https://api.cashfree.com/pg`, change `mode: 'sandbox'` in `script.js` to `mode: 'production'`, and update `CASHFREE_APP_ID` / `CASHFREE_SECRET_KEY` in Script Properties.
