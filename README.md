# eBay-Pok-mon-One-Piece-Deal-Alert-

# eBay Pokémon & One Piece Deal Alert (Tampermonkey)

Monitors eBay for Pokémon and One Piece trading cards — single cards and
sealed boxes — and alerts you when a new listing looks undervalued.
**Monitor only: it never buys, bids, or watches anything.**

## How it decides a "good deal"

For each watch phrase (for example `OP-04 booster box english sealed`):

1. It fetches the newest Buy It Now listings for that phrase.
2. It fetches recent **sold** listings for the same phrase and takes the
   median sold total (price + shipping), ignoring the highest/lowest
   quarter so freak prices don't skew it. Fewer than 8 sold samples =
   no market price, no alert.
3. If a new listing's total (price + shipping) is at least your chosen
   % below that sold median (default 20%), you get an alert with the
   listing link: panel feed + sound + browser notification, and a
   Discord message if you paste a webhook in the panel.

Panel filters: **Condition** (Any / New / Used) and **Seller location**
(Default / US only / Worldwide) apply to both the live search and the
sold-price comparison. Alerts can go to Discord (webhook) and/or
Telegram (bot token + chat ID from @BotFather) — both optional, both
stored only in your browser.

You can also set a hard ceiling per watch, e.g.
`Pokemon 151 booster bundle sealed | max 60` — anything at or under
$60 total alerts regardless of the sold median.

## Install

1. Install the Tampermonkey extension in Chrome (or Edge/Firefox).
2. Open Tampermonkey → **Create a new script**, delete the template,
   paste in `ebay-deal-alert.user.js`, save (Ctrl+S).
3. Open any `ebay.com` page. A **🎴 eBay Deal Alert** panel appears
   bottom-right.
4. Edit the watch phrases (one per line), set your % and minimum
   price, press **Start monitoring**. Keep that tab open.

The panel shows a **MONITORING** status pill, counters (checks done /
listings seen / deals found) and the last check time, so you can see
at a glance that it is actually running. **Test alert** fires a sample
alert to verify sound, notification and Discord before you rely on it.

The first scan of each watch only records what already exists — no
alert flood. After that, only new listings (and real price drops of
5%+) can alert. Press **Reset seen** to re-baseline.

## Tips for good results

- **Specific phrases beat broad ones.** `pokemon cards` mixes $1 commons
  with $5,000 graded cards, so its sold median means nothing. Use the
  actual product: `OP-09 booster box english`, `Charizard 151 PSA 10`,
  `Pokemon Prismatic Evolutions ETB sealed`.
- Shipping is included in every total, and eBay shows shipping for your
  account's location — check your eBay shipping address is the one you
  actually buy to.
- Proxy/custom/digital/empty-box style listings are filtered out, as
  are price-range ("$1 to $50") variation listings and listings whose
  shipping cost isn't shown (a deal can't be proven without it).
- Checking every 60s across a few watches is plenty. Much faster risks
  eBay showing a verification check; if that happens the bot pauses
  itself and waits for you to solve it and press Resume.

## Honest limits

- The sold median is a guide, not an appraisal. Condition, language,
  grading, and set differences inside one phrase can still produce
  false alerts — always open the listing and check before buying.
- It only sees listings while the eBay tab is open in your browser.
- eBay changes its page layout from time to time. The script reads the
  current card layout (`.s-card` family, verified against live search
  pages on 2026-12-09) with the older layout as fallback; if alerts
  stop entirely, the layout may have changed and the selectors need a
  refresh.
