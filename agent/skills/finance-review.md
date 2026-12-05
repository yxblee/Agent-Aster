---
description: Run a weekly or monthly personal finance review covering spending, budgets, cash flow, subscriptions, net worth, goals, and portfolio, with a few concrete suggestions.
---

Use this skill when the user asks for a finance review, a "how am I doing" check, or a month-end summary.

1. Default to the current month to date, compared with last month. If the user names a period, use that instead.
2. Collect the data with `finance_report`, issuing the calls together. Use `spending` grouped by category with the top 8, plus `budget_status`, `cashflow` for the last 3 months, `recurring`, `net_worth`, `goals`, and `portfolio` if any holdings exist.
3. Report it in a short message, using only the numbers the tools returned:
   - Spending total and change from last period, plus the top 3 categories with their amounts.
   - Budgets at or over 90%.
   - Savings rate this month compared with the 3-month average.
   - Subscriptions: the total per month, with new or price-changed ones flagged.
   - Net worth and its change, if a previous value is known.
   - Goals: on or off pace, and the monthly amount needed.
   - Portfolio: value, day and total P/L, and the largest position's share of the portfolio.
4. End with up to 3 specific, low-effort suggestions, such as cancelling an unused subscription, setting a budget for an uncapped category, or moving idle cash toward an off-pace goal. Present them as options, not investment advice.
5. Offer to create reminders for any suggestion the user accepts (with `reminders`), or to set a budget (with `finance` and `set_budget`).
