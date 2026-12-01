// Owner: 3b track A. Customer 360 "Money" tab: the customer's credit per concern (held from overpayments; used by an
// approved adjustment or refunded by payout). Contract slot: replace the body, keep the export and props.
import { getTranslations } from 'next-intl/server';
import type { Actor } from '@mmgc/platform';
import { Card, CardBody } from '@mmgc/ui';

export async function CustomerCreditSlot({ customerId: _customerId, actor: _actor }: { customerId: string; actor: Actor }) {
  const t = await getTranslations('payments.credit');
  return (
    <Card>
      <CardBody className="space-y-1">
        <h3 className="font-semibold">{t('title')}</h3>
        <p className="text-sm text-muted">{t('placeholder')}</p>
      </CardBody>
    </Card>
  );
}
