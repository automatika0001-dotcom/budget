# Changelog

What was added, changed or fixed, newest first. Add a line here with every push.

## 1.61.3 (2027-01-01)
- Savings interest counted like Citadele pays it: every month is 30 days of a 360-day year and payouts are in whole cents. 1058,76 € put in on 20 Dec earns 0,97 € before tax for December (the real payout), it was 1,02 €.

## 1.61.2 (2026-12-31)
- Buffer switches to catch-up right away when you go over the even pace today. Before, it waited until the next morning, so the graph said over while the buffer kept building. Correcting or deleting the payment brings the buffer back with the same goal date.
- A payment marked Not daily spending (also a reserve, rent or income of today) changes the even pace, the buffer and today's budget the same day, as in the graph.

## 1.61.1 (2026-12-29)
- Stats, Spending over time: the box under the graph says Over even pace or Under even pace and by how much, today's spending included. 0,00 counts as over. No more "Buffer now" there.

## 1.61.0 (2026-12-29)
- The day catch-up gets paid off, whatever is left of today above the minimum daily budget already builds the buffer. It goes back to catch-up only when nothing is left over (0,00 or less). Today's budget doesn't move because of the switch.
- Bars: what today adds is light blue in catch-up and yellow in the buffer, because it isn't locked in until the day is over. What an overspend eats stays see-through, both today's part and the main bar. A full buffer shows what it paid today the same way.
- The number on the bar is what's locked in, with today's part next to it.

## 1.60.0 (2026-12-28)
- Public app (test): its own download, address (public/), storage, server (worker-public/) and purple icon. Uses the same code, so updates reach both apps. No investments, own bank keys, owner mode or find my phone in it.
- Public app: tap a bank and log in (Latvia, Lithuania, Estonia, USA). Subscription 1 € a month or 9,60 € a year, access codes, cancel, delete account, privacy policy and terms (drafts) deep in Settings. Accounts come from email and password together.
- Both: new setup in short steps. Every step can be skipped; Today shows a progress bar with what's left and continues from there. Settings has Redo setup at the top, which keeps everything already filled in.
- Both: setup asks for the bank balance and bills still to pay, and explains how the app works.
- Both: projected salary is gone. Only money that has arrived counts. The salary calculators are gone from setup.
- Both: vacation mode lets you choose the budget-free weekdays for each period (weekends, every day or any mix) and edit it later.
- Goal screen no longer breaks without a goal.

## 1.59.3 (2026-12-28)
- Catch-up and buffer bars: "Today" with a capital T, also in "Done at".

## 1.59.2 (2026-12-28)
- Catch-up and buffer bars: labels show the month too (29 Dec).

## 1.59.1 (2026-12-28)
- Catch-up and buffer bars: every day has its own divider and amount, for today and the next 10 days.

## 1.59.0 (2026-12-28)
- Catch-up and buffer bars: a divider where each day ends if you stay within its budget, with the amount under it. Overspending moves them right away. Tap the bar for every day with its budget.
- Buffer: "Done at" was too early after a big overspend; it now follows the same day-by-day plan.

## 1.58.8 (2026-12-26)
- Today, This month: the bar is orange when you're over the even pace, green when not (red only when P.R.S.I. is all spent). Its mark is the even pace, same as Stats.

## 1.58.7 (2026-12-26)
- Today, This month: Spent and the bar use P.R.S.I. and daily spending, the same numbers as Stats. Before, both still had rent and bills in them.

## 1.58.6 (2026-12-26)
- Payment screen: shows when the bank booked it, when the phone reported it and the bank's own text, to see why a payment is on a certain day.

## 1.58.5 (2026-12-26)
- Bank sync: a payment counts on the day it was made (from the bank's own text), not the day the bank booked it. Payments from the last days are moved to the right day on the next sync, and the daily limits since then are worked out again. Closed months and dates you set yourself don't change.

## 1.58.4 (2026-12-23)
- Stats: the month arrows are right under the calendar, easier to reach. The calendar is always six weeks high, so they don't move between months. Year view keeps them on top.

## 1.58.3 (2026-12-23)
- How it adds up: business expenses and payments marked as not daily are together in "Spend excluded from daily".
- PRSI is now written P.R.S.I.

## 1.58.2 (2026-12-23)
- How it adds up: business expenses come off income instead of having a line. "Other costs" is gone; payments marked as not daily show as "Not daily", only when there are any.

## 1.58.1 (2026-12-23)
- How it adds up: only the main positions: income, from last month, savings, reserved, rent, utilities, other costs, PRSI, spent, left. Refunds and investments are part of income, internet is part of utilities.

## 1.58.0 (2026-12-23)
- How it adds up (Today and Stats): shows every position by name: salary and other income, savings, each reserve, rent, utilities, paid bills, investments, refunds and daily spending, down to what's left.
- Categories: a shop whose name only starts like one of yours (Homeopatiska aptieka and HOME CARE) no longer gets that shop's category when the app knows it as something else. That pharmacy was counted as rent.

## 1.57.3 (2026-12-22)
- Rebalance: the suggested amount in the field shows cents.

## 1.57.2 (2026-12-22)
- Today: asks about a payment the bank never booked (over 5 days): remove it, or keep it as paid. Before, this was only inside the folded Rebalance card.
- Bank sync: a reserved payment you only recategorised now takes the final amount when the bank books it (currency fees, for example). An amount you typed yourself stays.

## 1.57.1 (2026-12-22)
- Refunds: a payment refunded before the bank booked it is removed (the phone's refund notification used to be skipped, so the payment stayed as spent). Refunds still in the notification log are fixed once. If its month is already closed, the money goes into this month.
- Rebalance: shows payments the bank hasn't booked yet, and lists ones it never booked (over 5 days) with a Remove button.

## 1.57.0 (2026-12-22)
- Rebalance: works with the full bank account balance instead of what's left to spend. Shows what should be in the account (left, buffer, reserved, savings still in it) and, while typing, the difference and the new left to spend.
- Rebalance: money moved to savings accounts is not counted as being in the bank account.

## 1.56.2 (2026-12-22)
- Charts: the names above a chart (Spent, Limit...) are much easier to hit.

## 1.56.1 (2026-12-22)
- Daily budget chart: days far above the usual ones are cut with a gap in the bar and their real amount on top, so they don't flatten the rest.

## 1.56.0 (2026-12-22)
- Bottom menu: Today, Stats, Goal. Stats is in the middle and has the calendar on top. Income tab removed.
- Calendar shows one budget month; the same arrows and the same Rent & utilities switch drive the calendar and the charts.
- Shops and categories share one card. The over / under chart is gone (days under / over are boxes under Daily budget).
- Today: allowance folded into This month, one transactions list, the + button adds an expense or income.
- Goal: This month card removed, savings accounts listed once, goal settings folded.
- Settings: Expected salary (empty = off); rare settings folded.
- Speed: screens are kept and only shown on tap, charts are drawn after the page, shop categories are remembered, the 45-day limit replay runs only once.
- Fixed: a past day keeps the limit it had (switching catch-up or the buffer no longer recolours old days).
- Fixed: the buffer can't fill past its goal after an older payment is edited.
- Fixed: a buffer that has just filled shows the right budget at once, not only after the next refresh.
- Fixed: transfers to savings no longer count as spent in Transactions, can't be picked for a reserve, and keep their mark when a duplicate is merged.

## Before 1.56.0 (from the commit history)
- 2026-12-21 Transfers to savings accounts are left out of Where the money went, categories and sorting
- 2026-12-21 Catch-up card: After shows the budget once caught up, not the catch-up budget again
- 2026-12-21 Fix a quote that broke the app
- 2026-12-21 Savings accounts hint matches the interest rule
- 2026-12-21 Savings accounts: Citadele rule, interest on the calendar month's average balance (30/360), credited at month end after tax, any number of transfers; daily compounding as the other option
- 2026-12-20 Savings accounts: interest so far, this month and by next pay day (after tax)
- 2026-12-20 Savings accounts: tax on interest (default 25.5%, per account); only interest after tax counts toward the goal and its date
- 2026-12-20 Savings accounts: bar of how your savings split across accounts, and the goal date with and without yields
- 2026-12-20 Savings accounts with a yield (up to 5): mark payments as a transfer to one (not spending), set and change yields, interest counts toward the goal
- 2026-12-20 Stats under the graph: overspend over the even pace replaces the buffer until caught up
- 2026-12-20 Behind with an empty buffer: the Buffer switch turns off and Catch-up turns on; both go back when caught up
- 2026-12-20 Test threshold for the give-back case
- 2026-12-20 Even pace: buffer money from last month given back counts as money in, not as spending undone, so catch-up matches the graph
- 2026-12-20 Behind the even pace by more than the buffer holds: the buffer goes back into the budget and catch-up pays back the rest
- 2026-12-20 Calendar shows how far over the even pace you are when there's no buffer; behind with an empty buffer, catch-up takes over and the buffer waits
- 2026-12-19 Find my phone hint: the Worker address (find.brokastis.one is gone)
- 2026-12-19 Buffer: the daily budget you set is its minimum; Daily budget over time shows the last 30 days with a line where each month starts
- 2026-12-18 Buffer: no separate minimum, set either the days or the daily budget
- 2026-12-18 Buffer back to filling by its goal date (budget cut like catch-up); a refill set up today no longer changes yesterday's limit
- 2026-12-18 Investments: a purchase and a payout in different budget months are no longer netted, so buying today can't make last month overspent
- 2026-12-18 A month-end buffer top-up is capped at what the day really left, so late payments can't turn it into an overspend
- 2026-12-18 Buffer builds only from what you don't spend: budget while building is the even pace, never cut below it
- 2026-12-18 Remove skins and everything tied to them (Android video autoplay back off, no app update prompt)
- 2026-12-18 Skins in Settings: Default, Liquid glass over a one-hour nature film, Aurora, Neon, Dithered, Sunset layers; animations and touch effects; Android 1.5 lets the film autoplay
- 2026-12-18 Months run to the day before pay day; only an advance that has arrived starts the next month early (no predicted advance)
- 2026-12-17 Audit fixes: saving change never reaches a finished month (the 124 left bug); rebalance keeps the buffer; allowance shows buffer line; formula uses this morning's money; calendar figures from the budget itself; closed-month entries keep amount and date; dead code removed
- 2026-12-17 Goal history: only month and saved
- 2026-12-17 Goal history: tap a past month's Saved to correct it (savings record only), with a way back to the worked out amount
- 2026-12-17 Pay landing on pay day opens the new month (was treated as still waiting); a buffer refill goal from an earlier month is renewed
- 2026-12-17 Waiting for pay: daily budget is what's left plus the buffer; 0 only when only savings are left (shown as From savings today)
- 2026-12-17 Late pay: no expected salary; the month before runs on until the pay lands (what's left, then buffer, then savings at 0 budget), paid back with catch-up after; advance months take the saving when the salary lands
- 2026-12-17 Pay day before the pay lands: the month is planned with the expected salary (last one) for up to a week, a late salary counts from the month's start; a buffer still refilling gets a new goal date in the new month
- 2026-12-16 Budget months start when the advance arrives: the month before ends then (leftover to buffer, then savings); the month is planned with the salary still to come and to end before the next advance is due
- 2026-12-16 Payday to payday: Savings is the window's monthly saving only; last month's leftover comes off Left from before
- 2026-12-16 PRI renamed PRSI; Payday to payday shows savings (monthly saving and month-end leftover) and income after rent & reserves
- 2026-12-14 Buffer shown as one figure: how much you're under the even pace
- 2026-12-14 Buffer wording: 'in buffer' instead of 'put aside' so it can't be mixed up with reserves
- 2026-12-13 Spending chart: a day paid by the buffer has the draw in its limit (no false dip)
- 2026-12-13 Calendar and Payday to payday: Left is what you really have (from the budget, buffer included), with what was left from before the window
- 2026-12-12 Buffer: remove Give it back; switching the buffer off returns what's put aside to the budget
- 2026-12-11 Stats: daily budget over time chart (month and year), with spent per day and average / lowest / highest
- 2026-12-10 Buffer: tomorrow's budget leaves out the buffer finished tonight; a buffer done by this morning is put aside after yesterday
- 2026-12-08 Buffer stays on once full: kept put aside, refills by itself when days over use it, until switched off
- 2026-12-08 Incoming money: all of it counts as income unless you sort the payer out; the app asks about each new payer (Today, Calendar), per payment override in the income sheet
- 2026-12-07 Pay months: income is salary and advance only; a big bank payment is no longer called salary just for its size (rechecked once)
- 2026-12-07 Calendar and Payday to payday: pay months start at the advance when there is one (advance to the day before the next), income, spending and PRI counted over that window
- 2026-12-07 Month end: what's left tops up the buffer (building or built) first, only the rest goes to savings
- 2026-12-07 Calendar totals: Spent, Income / PRI and Left for the budget month (pay day to pay day), not the calendar month
- 2026-12-07 Settings text: APK 1.4
- 2026-12-07 Android 1.4: Firebase push for find my phone
- 2026-12-06 Find my phone: push only (no 30-second checks); the phone wakes on its own only every 6 hours for app updates; rings at most 10 minutes
- 2026-12-06 Buffer audit: buffer number is live (over today's budget eats it at once), being behind counts before a buffer can grow, put-aside money no longer counted twice in the even pace, a finished buffer is put aside after the day
- 2026-12-06 Find my phone: find page with PIN on the Worker, push (Firebase) plus polling backup, rings at full alarm volume through silent and Do Not Disturb, Stop on page, phone or app; APK self-update notification
- 2026-12-05 Buffer works like catch-up: today's budget = even pace minus what's missing spread to the goal date, recalculated live; going over lowers tomorrow; setup sheet on the same model
- 2026-12-03 Buffer = how far under the even pace you are; switching it back on offers to start again toward the same goal; buffer shown under the spending graph; saving the buffer setup keeps money already put aside
- 2026-12-03 Buffer sheet: no 'catch-up can't finish' block while catch-up waits for a buffer put aside
- 2026-12-01 Buffer lasts across months: a half-built buffer is put aside at month end (not saved); build progress counted against the even pace (no double counting)
- 2026-12-01 Buffer boxes: Budget today, Done at, no clipping; After leaves the built buffer out
- 2026-12-01 Catch-up and buffer: progress bars and small boxes instead of long sentences
- 2026-12-01 Built buffer: put aside, out of the daily budget; a day over takes the difference from it (orange, not over), catch-up waits until it is used up
- 2026-11-30 Remove the liquid effects and the lava look: buffer mode keeps the normal look
- 2026-11-28 Catch-up: set the daily budget or the days right on Today, linked as you type
- 2026-11-26 Graph: a day's limit starts where that day's spending starts, and the spent line never bulges past its points
- 2026-11-26 A new monthly saving always counts from today
- 2026-11-26 Date the saving raised on 26 Nov so earlier days keep their limit
- 2026-11-26 Monthly saving changed mid-month counts from that day (or the whole month, your choice); refunds from an investment shop count as paid back
- 2026-11-25 Catch-up gets you back to the even pace: today's limit is the even pace minus what is behind, never under the minimum
- 2026-11-25 Catch-up line: the whole amount behind, today's budget and the real next days
- 2026-11-22 Audit: real catch-up limits everywhere, entries count on their own day, category tools, search, undo, cleanup
- 2026-11-22 Payday to payday: the budget months' own numbers, so PRI minus Spent is what is left
- 2026-11-22 Yesterday line uses the catch-up limit that day had, not the normal one
- 2026-11-22 Sort shops: move a shop with all its payments to another category; × keeps it unsorted
- 2026-11-21 Rule: always ask before using any browser tool
- 2026-11-21 Bank sync: a payment stays on the day it first showed up; repair ones that moved
- 2026-11-20 Calendar: income or PRI by the rent switch, no month net
- 2026-11-20 Calendar: PRI (income after rent, utilities, exclusions and reserves) when the rent switch is off
- 2026-11-20 Totals: investments count only by P&L, a gain as income and a loss as spending
- 2026-11-20 Calendar: investments as their own figure, net for the month
- 2026-11-20 Payday to payday and transaction totals: investments as their own figure so the result matches the account
- 2026-11-20 Spending totals count investments only for the part not paid back
- 2026-11-20 Investment payouts left out of income totals (budget unchanged)
- 2026-11-19 1.31.0: Catch-up switch back: on = starts by itself when you overspend, off = never; the app's look doesn't change while catching up
- 2026-11-17 1.30.0: any single expense can be marked not daily spending (comes off the money, never overspend or catch-up)
- 2026-11-17 1.29.0: Calendar lists every payday-to-payday month with spent, income and the difference
- 2026-11-16 Tests for pooled investments and automatic catch-up
- 2026-11-16 1.28.0: automatic catch-up at your minimum daily budget (same budget every catch-up day), catch-up switch hidden, overspend can be erased or lowered in Settings, minimum daily budget in Settings and setup
- 2026-11-16 1.27.4: investments are pooled: all payouts against all money put in, nothing is still out while the payouts cover it
- 2026-11-13 1.27.3: no more duplicates when a phone-logged payment is reserved and then finalised by the bank; existing duplicates repaired on the next sync
- 2026-11-12 1.27.2: short-term investment payments are planned costs too: never a day's overspend
- 2026-11-12 1.27.1: catch-up and buffer show the fewest possible days and don't accept fewer
- 2026-11-12 1.27.0: catch-up and buffer windows: days, daily budget and minimum linked live (minimum only limits); buffer can be turned on while catching up and is built right after; categories can be marked not daily spending (business expenses by default)
- 2026-11-12 1.26.0: Buffer mode (lava look) next to Catch-up as two switches, lower on the page; catch-up and buffer windows: days and minimum only; both keep their finishing day and adjust the daily budget by themselves (lower when you go over, later at the minimum, back up when money comes in)
- 2026-11-12 1.25.2: payouts don't pay back orders made on their own day; a shop named just VEIKALS keeps its category; catch-up counts last month's overspend not paid back yet
- 2026-11-12 1.25.1: Investments folded by default (still out in the header); open it to see every investment and which payout paid what back
- 2026-11-12 1.25.0: reserved (pending) card payments sync from every bank, not only Plaid; the final payment takes the reservation over; pending tag in the list
- 2026-11-12 1.24.2: catch-up ends when money coming in puts you back on pace; investment line shows Received (paid back + profit)
- 2026-11-11 1.24.1: catch-up level = days done out of all days, boxes inside cards see-through so the level shows
- 2026-11-11 1.24.0: catch-up liquid level shows progress: empty at the start, full when caught up
- 2026-11-11 1.23.5: Still out counts everything not paid back, P&L so far only paid-back investments
- 2026-11-11 1.23.4: P&L so far leaves out what is still out
- 2026-11-11 1.23.3: Still out and P&L under Short-term investment in Stats
- 2026-11-10 1.23.2: investments shown one figure per line
- 2026-11-10 1.23.1: shorter investment wording
