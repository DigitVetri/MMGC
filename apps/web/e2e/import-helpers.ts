import { expect, type Page } from '@playwright/test';
import { XLSX_MIME, importSheet } from './import-fixtures';

/** Uploads (or finds — same bytes, same batch) a synthetic import; with `checked`, maps it and runs the checks once. */
export async function ensureImport(page: Page, baseURL: string, tag: string, opts: { checked?: boolean; messy?: boolean } = {}): Promise<string> {
  const res = await page.request.post('/admin/import/upload', {
    headers: { Origin: new URL(baseURL).origin },
    multipart: { file: { name: `${tag}.xlsx`, mimeType: XLSX_MIME, buffer: await importSheet(tag, { messy: opts.messy }) } },
  });
  const body = (await res.json()) as { status: string; data?: { batchId: string }; message?: string };
  expect(body.status, body.message).toBe('ok');
  const id = body.data!.batchId;
  if (opts.checked) {
    await page.goto(`/admin/import/${id}`);
    if (await page.getByRole('button', { name: 'Confirm mapping' }).isVisible()) {
      await page.getByLabel('Balances as of').fill('2026-11-27');
      // Minor 8: the sheet has no branch column, so the branch is chosen (never assumed).
      await page.getByLabel('Branch for customers without a branch').selectOption('HO');
      await page.getByRole('button', { name: 'Confirm mapping' }).click();
      await expect(page.getByRole('button', { name: 'Run the checks' })).toBeVisible();
    }
    if (await page.getByRole('button', { name: 'Run the checks', exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'Run the checks', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Report' })).toBeVisible({ timeout: 60_000 });
    }
  }
  return id;
}
