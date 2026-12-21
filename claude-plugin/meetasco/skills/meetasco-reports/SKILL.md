---
name: meetasco-reports
description: Use when the user asks for a report, summary, standup, status update or "who did what" on their meetasco boards (weekly reports, member performance, overdue work, sprint/board status). Explains which meetasco tools to call and how to lay the report out.
---

# meetasco reports

meetasco boards hold lists and cards. Every change is in the activity log, so "who did what, when" is answerable.

## Pick the tools

| The user wants | Call |
|---|---|
| Which board? | `list_boards` (ask only if several boards fit) |
| Who finished / created / moved what in a period | `member_report` with `board_id`, `since`, `until` |
| Board status, progress, overdue, due soon | `board_summary` |
| How loaded each person is right now | `team_workload` |
| The exact sequence of events | `get_board_activity` (filter with `member`, `action`, `since`, `until`) |
| Specific cards (e.g. all open bugs for Ana) | `search_cards` |
| Detail on one card | `get_card` |

Dates are the team's local clock time: `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`. A plain `until` date includes that whole day.
"This week" means Monday to today; "last week" means the previous Monday to Sunday. Work out the dates and say which range you used.

## Write the report

1. **Headline**: one or two sentences with the overall picture (e.g. "12 cards done, 3 overdue, Ana closed the most").
2. **Per person**: completed (with card titles), still open, overdue. Use a table when there are 3+ people.
3. **Risks**: overdue cards and cards due in the next 7 days, with owner and due date. Mention unassigned open work.
4. **Board progress**: cards per list and done %.

Keep it factual: count only what the tools return, and don't rank people as "good" or "bad". If a member has no activity, say "no recorded activity in this period" rather than guessing why.

## Writing back (only when asked)

- Post the report as a comment with `add_comment`, or create a card (e.g. "Weekly report – Dec 15–21") with `add_card`, description in Markdown.
- Confirm with the user before archiving cards or lists, or changing many cards at once.
