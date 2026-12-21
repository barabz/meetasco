# meetasco plugin for Claude Code

Lets Claude read and work on your meetasco boards: boards, lists, cards, descriptions, due dates,
checklists, comments, labels, members, the activity log, and reports on who did what.

## Install

1. In Claude Code:
   ```
   /plugin marketplace add barabz/meetasco
   /plugin install meetasco@meetasco
   ```
2. Restart Claude Code, run `/mcp`, pick **meetasco** and choose **Authenticate**.
   Your browser opens meetasco: sign in if asked and click **Allow**.
3. Done. Disconnect any time in meetasco under **Settings → Connect Claude**.

Self-hosted meetasco? Set `MEETASCO_URL` (for example `http://localhost:8000`) before starting Claude Code.

No browser (servers, scripts)? Create an access token in **Settings → Connect Claude** and add the server yourself:
`claude mcp add --transport http meetasco https://meetasco.vercel.app/api/mcp --header "Authorization: Bearer mtk_…"`

### Claude on the web and Claude Desktop

Settings → Connectors → **Add custom connector**, address `https://meetasco.vercel.app/api/mcp`, then **Connect** and **Allow**.

## Try

- "List my meetasco boards"
- "On the Website board, add a card 'Fix login bug' to To do, due Friday 5pm, assign Ana, label Bug, with a checklist: reproduce, fix, test"
- "Weekly report for the Website board: who finished what, what's overdue, what's due next week"
- "Move every card labelled QA in Doing to Review"

## Tools

**Read:** `whoami`, `list_boards`, `get_board`, `get_lists`, `get_cards_by_list`, `get_card`, `get_my_cards`,
`search_cards`, `get_board_members`, `get_board_labels`, `get_card_comments`, `get_board_activity`,
`get_card_activity`, `get_attachments`

**Reports:** `member_report`, `board_summary`, `team_workload`

**Write:** `create_board`, `update_board`, `add_list`, `rename_list`, `archive_list`, `add_card`, `update_card`,
`move_card`, `archive_card`, `restore_card`, `add_comment`, `update_comment`, `add_checklist`,
`add_checklist_item`, `update_checklist_item`, `delete_checklist_item`, `add_label_to_card`,
`remove_label_from_card`, `assign_member`, `unassign_member`

Claude acts as you, with your board permissions. Disconnect it (or revoke a token) in Settings any time to cut access.
