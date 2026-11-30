// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { DEFAULT_GOLD_LOAN_CHAIN, chainDefinitionSchema } from '@mmgc/domain';
import { messages } from '@/i18n/messages';

const add = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ addChainVersionAction: add, saveEscalationSettingAction: vi.fn() }));

import { ChainEditor } from './chain-editor';

beforeEach(() => { add.mockReset(); add.mockResolvedValue({ status: 'ok', message: 'Saved as version 3.' }); });
afterEach(cleanup);

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save as a new version' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, save the new version' })); });
  const fd = add.mock.calls[0]![1] as FormData;
  return { fd, def: JSON.parse(String(fd.get('definition'))) };
};

describe('chain editor', () => {
  it('saving unchanged sends the same definition and the version it started from', async () => {
    wrap(<ChainEditor requestType="GOLD_LOAN" version={2} definition={DEFAULT_GOLD_LOAN_CHAIN} />);
    const { fd, def } = await save();
    expect(def).toEqual(DEFAULT_GOLD_LOAN_CHAIN);
    expect(fd.get('expectedVersion')).toBe('2');
    expect(fd.get('requestType')).toBe('GOLD_LOAN');
  });
  it('removing a step drops references to it; moving keeps only earlier references', async () => {
    wrap(<ChainEditor requestType="GOLD_LOAN" version={2} definition={DEFAULT_GOLD_LOAN_CHAIN} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove step 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move step 2 up' }));
    const { def } = await save();
    expect(def.steps.map((s: { code: string }) => s.code)).toEqual(['MD_APPROVAL', 'OH_APPROVAL', 'PAYOUT_PREPARE', 'PAYOUT_CHECK']);
    expect(def.steps[0].differentFrom).toEqual(['RAISER', 'APPRAISER_OF_RECORD']);
    expect(chainDefinitionSchema.safeParse(def).success).toBe(true);
  });
});
