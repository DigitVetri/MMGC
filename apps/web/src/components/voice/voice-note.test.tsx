// @vitest-environment jsdom
// Stage 10 · E — the mic types what was said into the box; "Write it up" replaces it with the AI's note (amounts, dates,
// next steps, and the original words when not English) for the person to check; no mic → a hint to type.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { FakeAiProvider } from '@mmgc/ai';
import { messages } from '@/i18n/messages';

const structureNoteAction = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ structureNoteAction }));
import { VoiceNote } from './voice-note';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition; });
const show = () => render(<NextIntlClientProvider locale="en" messages={messages}><form><VoiceNote id="n" name="note" /></form></NextIntlClientProvider>);

describe('VoiceNote', () => {
  it('speech is typed into the box; write-up gives an editable note with amounts and the original words', async () => {
    let rec: { onresult: (e: unknown) => void; onend: () => void; lang: string } | null = null;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = class {
      lang = ''; continuous = false; interimResults = false; onresult = null; onend = null; onerror = null;
      constructor() { rec = this as never; }
      start() {} stop() { rec!.onend(); }
    };
    show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '🎤 Speak' })); });
    expect(rec!.lang).toBe('ta-IN');
    await act(async () => { rec!.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'வாடிக்கையாளர் ₹25,000 வெள்ளிக்கிழமை கட்டுவார்' }], { isFinal: true })] }); });
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.value).toBe('வாடிக்கையாளர் ₹25,000 வெள்ளிக்கிழமை கட்டுவார்');
    const data = await new FakeAiProvider().structureNote({ text: box.value, today: '2026-12-04' });
    structureNoteAction.mockResolvedValue({ status: 'ok', message: 'Written up.', data: { ...data, note: 'Customer will pay ₹25,000 on Friday.', dates: [{ date: '2026-12-11', what: 'promised payment' }] } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Write it up' })); });
    expect(box.value).toBe('Customer will pay ₹25,000 on Friday.\nAmounts: ₹25000 (fake: amount said)\nDates: 2026-12-11 (promised payment)\nSaid: வாடிக்கையாளர் ₹25,000 வெள்ளிக்கிழமை கட்டுவார்');
    expect(screen.getByRole('status').textContent).toMatch(/Check every amount and date/);
    fireEvent.change(box, { target: { value: 'Edited by me' } });
    expect(box.value).toBe('Edited by me');
  });

  it('no speech recognition → a hint to type', () => {
    show();
    expect(screen.getByText('This browser cannot listen. Type the note.')).toBeTruthy();
  });
});
