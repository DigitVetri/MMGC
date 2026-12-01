// Pure helper for the decided-rules list: an ISO date as the app shows dates ("1 Dec 2026").
const fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const decidedOnText = (iso: string): string => fmt.format(new Date(`${iso}T00:00:00Z`));
