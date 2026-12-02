// Owner: 3b track E. Dates as staff read them ("1 Dec 2026", never ISO) — the same on the server and in the browser.
const FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function dayText(iso: string): string {
  return FMT.format(new Date(`${iso}T00:00:00Z`));
}
