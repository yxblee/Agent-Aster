---
description: Deliver the daily morning brief (weather, top tasks, reminders, dates, money and markets, relationships, pending approvals) in one short message.
---

1. Call `morning_brief` with `mark_delivered: true`. Don't call it twice in a turn.
2. Write one message that someone can read in about 20 seconds, in this order. Skip any section with nothing in it:
   - **Greeting line**: weekday and date, plus weather in a few words (high/low and conditions, and rain if likely).
   - **Today**: the top 3 tasks, plus reminders due today or overdue, marking overdue ones.
   - **Coming up**: renewals, bills, deadlines, birthdays and anniversaries inside their lead window, each with its date. Suggest an action for each birthday.
   - **Money**: the market one-liner (S&P 500, Nasdaq, 10Y yield, BTC with % moves), notable watchlist or holdings movers (over ±3% or a triggered watch), and any budget at 90% or more.
   - **People**: up to 2 catch-up suggestions, each with a suggested message or reason.
   - **Needs you**: pending approvals, each as a Y/N question.
3. Calendar and email aren't connected yet. Add one short line pointing that out only the first time in a conversation, not every day.
4. End with one question or offer ("Want me to draft the note to Sam?").
5. If the user opened with a specific request, answer it first and keep the brief to the Today and Needs-you lines.
