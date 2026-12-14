import type { TourStep } from '../components/BoardTour';

/** For someone who just created a board (it starts empty). */
export const OWNER_TOUR: TourStep[] = [
  {
    title: 'Welcome to your new board',
    body: 'This quick tour shows what you can do here. It takes about a minute. You can skip it anytime and replay it later with the ? button.',
  },
  {
    target: '.kanban-board .add-list-btn',
    title: 'Start with lists',
    body: 'Lists are the stages your work moves through, like “To do”, “In progress” and “Done”. Click “Add new list” to make your first one. You can also use the orange button at the top.',
  },
  {
    title: 'Cards are your tasks',
    body: 'Once you have a list, add cards with the + on the list. Click a card to give it a due date, priority, labels and people, write a description (type [] for a checklist), comment, and attach files. Drag cards between lists as work moves along.',
  },
  {
    target: '.view-tabs',
    title: 'Kanban or table',
    body: 'Switch between the board view and a table of every card, handy for scanning dates and owners.',
  },
  {
    target: '.board-controls .bt-search',
    title: 'Find anything fast',
    body: 'Search cards on this board, show only “My cards”, filter by label, priority, person or due date, and sort the lists.',
  },
  {
    target: '[title="Invite"]',
    title: 'Invite your team',
    body: 'Share an invite link so teammates can join this board. You decide what members are allowed to do.',
  },
  {
    target: '[title="Roles & people"]',
    title: 'Roles and permissions',
    body: 'Create roles like “QA” or “Project manager”, choose what each role can do, and give them to people.',
  },
  {
    target: '.board-tool-group',
    title: 'Board tools',
    body: 'Here you’ll find priorities, the activity history, uploaded media, archived items, team workload, possible duplicate cards and board settings.',
  },
  {
    title: 'Rules for each list',
    body: 'Open the ⋯ on any list and choose “Manage list” to set rules: mark cards done when they arrive, limit how many cards a list holds, choose who can move cards in and out, and auto-assign or notify people.',
  },
  {
    target: '.board-zoom',
    title: 'Zoom the board',
    body: 'Zoom out to see more lists at once, or in to read cards more easily. Your zoom is remembered for each board.',
  },
  {
    target: '[title="Board tour"]',
    title: 'You’re all set',
    body: 'Click this ? whenever you want to see the tour again. Have fun planning!',
  },
];

/** For someone who joined a board through an invite. */
export const MEMBER_TOUR: TourStep[] = [
  {
    title: 'Welcome to the board',
    body: 'You’ve joined your team’s board. Here’s a quick look around. You can skip it anytime and replay it later with the ? button.',
  },
  {
    target: '.kanban-column',
    title: 'Lists and cards',
    body: 'Each list is a stage of the work and each card is a task. Click a card to see its details, due date, checklist and comments. Drag cards between lists when you have permission.',
  },
  {
    target: '.board-controls .bt-search',
    title: 'Find your work',
    body: 'Use “My cards” to see only what’s assigned to you, or search and filter by label, priority, person or due date.',
  },
  {
    target: '[title="Team workload"]',
    title: 'Team workload',
    body: 'See how much everyone has on their plate and who has room for more.',
  },
  {
    target: '[aria-label^="Notifications"]',
    title: 'Stay in the loop',
    body: 'You’ll get a notification when you’re assigned to a card, mentioned in a comment, or when something you own is due.',
  },
  {
    target: 'a[href="/feedback"]',
    title: 'Tell us what you think',
    body: 'Found a bug or have an idea? Send it from the Feedback page.',
  },
  {
    target: '[title="Board tour"]',
    title: 'That’s it',
    body: 'Click this ? anytime to see the tour again.',
  },
];

/* ── which tours a person has already seen (per account, in this browser) ── */
const key = (userId: number | undefined, kind: string) => `meetasco_tour_${kind}_${userId ?? 0}`;
export const tourSeen = (userId: number | undefined, kind: string) => localStorage.getItem(key(userId, kind)) === '1';
export const markTourSeen = (userId: number | undefined, kind: string) => localStorage.setItem(key(userId, kind), '1');
