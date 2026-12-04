// Stage 10 · F — morning brief and Ask MMGC-360 (PDF §15 rows 6 and 7: "Every figure is checked against the data before it
// is sent"; "Plain-English questions answered from live data, within the asker's permissions").
import { z } from 'zod';

/** ai.morningBrief.recipients (REQUIRED, MMGC's): who gets the brief. Unset → prepared for MDs only, with a reminder. */
export const aiBriefRecipientsSchema = z.object({ who: z.enum(['MDS', 'MDS_AND_OH']) }).strict();
/** ai.ask (DV 10.154–10.162): questions a day per person (MDs unlimited). */
export const aiAskSchema = z.object({ perDay: z.number().int().min(1).max(500) }).strict();

export interface BriefFigure { key: string; label: string; value: string }
const PLACEHOLDER = /\{\{([a-zA-Z0-9_]+)\}\}/g;

/**
 * The verifier: a written line keeps only figures it names by placeholder; any other digit in the line (a number the
 * writer made up), or a placeholder for a figure that does not exist, drops the line. Returns the filled lines and how
 * many were dropped.
 */
export function briefVerify(lines: readonly string[], figures: readonly BriefFigure[]): { lines: string[]; dropped: number } {
  const byKey = new Map(figures.map((f) => [f.key, f.value]));
  const out: string[] = []; let dropped = 0;
  for (const raw of lines) {
    const keys = [...raw.matchAll(PLACEHOLDER)].map((m) => m[1]!);
    const rest = raw.replace(PLACEHOLDER, '');
    if (/\d/.test(rest) || keys.some((k) => !byKey.has(k)) || !raw.trim()) { dropped += 1; continue; }
    out.push(raw.replace(PLACEHOLDER, (_m, k: string) => byKey.get(k)!).trim());
  }
  return { lines: out, dropped };
}

/** Without AI: one plain line per figure. */
export const plainBrief = (figures: readonly BriefFigure[]) => figures.map((f) => `${f.label}: ${f.value}`);

export const ASK_TOOLS = ['OPEN_LOANS', 'CUSTOMER_LOANS', 'ON_COLLECTION_LIST', 'REQUESTS_WAITING', 'COLLECTED_BETWEEN', 'FROZEN_LOTS'] as const;
export type AskTool = (typeof ASK_TOOLS)[number];

/** Asked about pay, people's behaviour, permissions or full identity numbers → refused before anything runs (DV 10.156–10.157). */
export function askRefusal(q: string): 'PAY' | 'PERMISSIONS' | 'IDENTITY' | null {
  if (/salar|payroll|pay ?slip|incentive|advance to staff|சம்பள/i.test(q)) return 'PAY';
  if (/permission|password|role[s]? of|who can (see|approve)/i.test(q)) return 'PERMISSIONS';
  if (/aadhaar (no|number)|full (aadhaar|pan)|pan number|account number/i.test(q)) return 'IDENTITY';
  return null;
}
/** Long digit runs in a question (phone, Aadhaar, account) are masked before it goes to AI. */
export const maskQuestion = (q: string) => q.replace(/\d[\d\s-]{5,}\d/g, (m) => 'X'.repeat(m.replace(/\D/g, '').length));
