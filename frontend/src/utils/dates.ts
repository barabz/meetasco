/**
 * Due dates and start dates are stored as the time the person picked ("5:00 pm on Dec 22"), not as a
 * moment in UTC. Read them back exactly as picked, ignoring any time-zone suffix, so every screen shows
 * the same day and time (the card, the card window, the calendar, the dashboard and the filters).
 */
export const wallDate = (iso: string) => new Date(iso.replace(/(Z|[+-]\d{2}:?\d{2})$/, ''));
