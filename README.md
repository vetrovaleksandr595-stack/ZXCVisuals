# ZXCVisuals

Static site with Vercel Node.js functions, Supabase, WayForPay checkout, signed license keys, and protected account pages.

## Setup

1. Apply `supabase/schema.sql` to a new database. For an existing database, run `supabase/migration_wayforpay_vip.sql`.
2. Set server environment variables in Vercel: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_ANON_KEY`, `SECRET_MASTER_KEY`, `WAYFORPAY_MERCHANT`, `WAYFORPAY_SECRET_KEY`, `ADMIN_EMAIL`, and a long random `ADMIN_PASSWORD`. Optional mail delivery uses `RESEND_API_KEY` and a verified `RESEND_FROM` sender.
3. Redeploy after changing environment variables. Keep service role, signing, payment, and admin secrets server-side.

The public checkout is priced and processed in UAH. WayForPay may let a card issuer convert a foreign card charge; the shop settlement currency and payout destination depend on the merchant account. Apple Pay and Google Pay appear only when enabled and available for the card. RUB and SBP are not offered.

## Pages and endpoints

- `/` displays the pricing and checkout.
- `/admin.html` is protected by the `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment values. It creates a Supabase Auth account, assigns a signed key, and returns a one-time password recovery link. If Resend is configured, the link and key are emailed instead.
- `/account.html` signs users in through Supabase Auth and displays assigned access.
- `POST /api/create-payment` creates a fixed-price UAH WayForPay invoice.
- `POST /api/webhook` verifies the WayForPay HMAC signature and atomically records successful payment and the signed key.
- `GET /api/check-order?order_id=<uuid>` returns the paid order key to its private receipt page.
- `POST /api/admin/login`, `/api/admin/issue`, and `/api/admin/logout` serve the VIP page.
- `POST /api/account/login` serves the account page.

Prices are fixed on the server: 99, 169, and 399 UAH. Change `PLANS` in `api/create-payment.js` with the visible prices in `index.html` when updating them.
