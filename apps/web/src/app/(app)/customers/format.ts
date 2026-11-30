/** 'YYYY-MM-DD' (an IST business date) shown as 'DD-MM-YYYY'; anything else is returned unchanged; empty → ''. */
export function formatDateIN(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}
