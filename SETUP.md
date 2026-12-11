# eBay Deal Alert — Setup Guide (for the buyer)

Plain-English setup. No coding needed. The bot only **monitors** eBay — it never buys, bids, or watches anything.

## 1. Install Tampermonkey
1. Open **Google Chrome** on your Mac/Windows computer (the bot needs an open browser tab; it does not run on iPhone alone).
2. Install the **Tampermonkey** extension from the Chrome Web Store.
3. Open this link in Chrome and click **Install**:
   https://raw.githubusercontent.com/pythonicshariful/eBay-Pok-mon-One-Piece-Deal-Alert-/main/ebay-deal-alert.user.js
   (Tampermonkey will update the script itself when a new version is released.)

## 2. Open eBay and start
1. Go to https://www.ebay.com/ and sign in (optional, but recommended).
2. A dark panel **"eBay Deal Alert"** appears at the bottom-right.
3. Click **Start monitoring** and keep this tab open. That is the whole bot.
4. First scan of each watch only records what already exists (baseline) — alerts start from the second scan.

## 3. Where do alerts go? (set this up in the panel)
Alerts always appear in the panel itself, with a sound and a browser notification. To also get them on your phone, set up **one** of these:

### Discord (recommended)
1. In Discord, open your server → **Server Settings → Integrations → Webhooks → New Webhook**.
2. Pick a channel, click **Copy Webhook URL**.
3. Paste the URL into the panel field **"Discord webhook"**.
4. Click **Start monitoring**, then **Test alert** — a test message must appear in your Discord channel. If it does not, the URL is wrong or the webhook was deleted.

### Telegram
1. In Telegram, open **@BotFather** → send `/newbot` → follow the steps → copy the **token**.
2. Open **@userinfobot** → it shows your **chat ID** (a number).
3. Paste the token into **"Telegram bot token"** and the chat ID into **"Telegram chat ID"**.
4. **Message your new bot once** (send it any text), otherwise Telegram will not deliver.
5. Click **Test alert** — a test message must arrive in Telegram.

## 4. Watches (what it looks for)
- One search phrase per line, e.g. `OP-04 booster box english sealed` or `Pokemon 151 booster bundle sealed`.
- Add `| max 60` after a phrase to alert on anything at or under $60 total.
- **Condition** (Any / New / Used) and **Seller location** (Default / US only / Worldwide) filter every search.
- Specific phrases work far better than broad ones like "pokemon cards" — broad phrases mix singles and boxes, so the sold-price median becomes meaningless.
- **Alert if % below sold median**: 20 means a new listing must be at least 20% cheaper (price + shipping) than the median of recent sold listings.

## 5. What the log means
- `Baseline set ...` — normal, first scan.
- `DEAL $... total — ... (28% below sold median)` — a real deal; the link is in the panel.
- `Check failed ... HTTP 403` or `Failed to fetch` — eBay is rate-limiting this browser. The bot now retries a different way (Tampermonkey request, then a hidden page load) and slows down for 10 minutes after 3 failures in a row. Wait, then press **Resume** / **Start** again. If it keeps failing, wait an hour and reduce the number of watches.
- `Paused — solve the eBay check in this tab` — eBay showed a verification page. Solve it in the tab, then press **Resume**. The bot never tries to solve it itself.

## 6. Important limits
- The eBay tab must stay open and the computer awake — closing it stops monitoring.
- On iPhone you can **receive** Discord/Telegram alerts, but the monitor itself cannot run there.
- A deal alert is a link for you to open and buy yourself — the bot never purchases.
