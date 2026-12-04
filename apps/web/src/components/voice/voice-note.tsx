'use client';
// Stage 10 · E: a note box with a mic (the phone's own speech recognition, Tamil or English; up to 2 minutes; the words
// are typed into the box — no audio is kept or sent) and "Write it up" (AI turns the words into a short English note with
// the amounts, dates and next steps it heard). Everything stays editable; the person checks it before saving the form.
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Select, Textarea } from '@mmgc/ui';
import { IDLE, type ActionState } from '@/lib/action-state';
import { structureNoteAction } from './actions';

const MAX_MS = 120_000;
type Rec = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };
const recogniser = (): (new () => Rec) | null => {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

export function VoiceNote({ id, name, rows = 3, maxLength = 1000, required = false }: { id: string; name: string; rows?: number; maxLength?: number; required?: boolean }) {
  const t = useTranslations('ai.voice');
  const [text, setText] = useState('');
  const [lang, setLang] = useState('ta-IN');
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  const rec = useRef<Rec | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setSupported(recogniser() !== null); }, []);

  function start() {
    const R = recogniser();
    if (!R) { setSupported(false); return; }
    const r = new R();
    r.lang = lang; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => {
      let said = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) if (e.results[i]!.isFinal) said += e.results[i]![0]!.transcript;
      if (said) setText((x) => `${x}${x && !x.endsWith(' ') ? ' ' : ''}${said.trim()}`.slice(0, maxLength));
    };
    r.onend = () => { setListening(false); if (timer.current) clearTimeout(timer.current); };
    r.onerror = () => { setListening(false); setMsg(t('micError')); };
    rec.current = r; r.start(); setListening(true); setMsg(null);
    timer.current = setTimeout(() => r.stop(), MAX_MS);
  }
  const stop = () => rec.current?.stop();

  async function writeUp() {
    setBusy(true); setMsg(null);
    const fd = new FormData(); fd.set('text', text);
    const r = (await structureNoteAction(IDLE as ActionState, fd)) as ActionState<{ note: string; language: string; amounts: { rupees: string; what: string }[]; dates: { date: string; what: string }[]; nextSteps: string[] }>;
    setBusy(false);
    if (r.status !== 'ok' || !r.data) { setMsg(r.status === 'error' ? r.message : t('failed')); return; }
    const d = r.data;
    const lines = [d.note];
    if (d.amounts.length) lines.push(`${t('amounts')}: ${d.amounts.map((a) => `₹${a.rupees} (${a.what})`).join('; ')}`);
    if (d.dates.length) lines.push(`${t('dates')}: ${d.dates.map((a) => `${a.date} (${a.what})`).join('; ')}`);
    if (d.nextSteps.length) lines.push(`${t('next')}: ${d.nextSteps.join('; ')}`);
    if (d.language !== 'en') lines.push(`${t('original')}: ${text}`);
    setText(lines.join('\n').slice(0, maxLength));
    setMsg(t('checkIt'));
  }

  return (
    <div className="space-y-2">
      <Textarea id={id} name={name} rows={rows} maxLength={maxLength} required={required} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        {supported ? (
          <>
            <Select aria-label={t('language')} value={lang} onChange={(e) => setLang(e.target.value)} className="w-auto">
              <option value="ta-IN">தமிழ்</option><option value="en-IN">English</option>
            </Select>
            {listening
              ? <Button type="button" variant="secondary" onClick={stop}>{t('stop')}</Button>
              : <Button type="button" variant="secondary" onClick={start}>{t('speak')}</Button>}
          </>
        ) : <span className="text-xs text-muted">{t('noMic')}</span>}
        <Button type="button" variant="secondary" disabled={busy || text.trim().length < 5} onClick={writeUp}>{busy ? t('writing') : t('writeUp')}</Button>
      </div>
      {msg && <p role="status" className="text-xs text-muted">{msg}</p>}
    </div>
  );
}
