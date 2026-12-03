// Owner: 3a track F. "What does the customer want?" → the guided gold-loan journey (spec §2.4).
// Only opaque ids ever go in this page's URL (?customer= / ?appraisal= / ?request= [&use=]); the CID is sent by POST.
import { getTranslations } from 'next-intl/server';
import { isUuid } from '@mmgc/domain';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { AppraisalView, ChoiceView, CustomerView, NotFoundView, RequestStatusView, ServicePicker } from './views';

type SP = Promise<{ service?: string; customer?: string; appraisal?: string; request?: string; use?: string }>;

export default async function NewLoanPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'requests.raise' });
  const sp = await searchParams;
  const t = await getTranslations('goldLoan');
  const id = (v: string | undefined) => (v && isUuid(v) ? v : null);

  let body;
  // ?request=<id>&use=<appraisal id>: send a returned request again on another appraisal of the customer.
  if (sp.request !== undefined) body = id(sp.request) ? <RequestStatusView user={user} requestId={sp.request!} useAppraisalId={id(sp.use)} /> : <NotFoundView what="request" />;
  else if (sp.appraisal !== undefined) body = id(sp.appraisal) ? <ChoiceView user={user} appraisalId={sp.appraisal!} /> : <NotFoundView what="appraisal" />;
  else if (sp.customer !== undefined) body = id(sp.customer) ? <AppraisalView user={user} customerId={sp.customer!} /> : <NotFoundView what="customer" />;
  else if (sp.service === 'gold') body = <CustomerView />;
  else body = <ServicePicker actor={user.actor} />;

  const title = sp.request !== undefined ? t('status.title') : sp.service || sp.customer || sp.appraisal ? t('journeyTitle') : t('newTitle');
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title={title} subtitle={sp.request === undefined && !sp.service && !sp.customer && !sp.appraisal ? t('newSubtitle') : undefined} />
      {body}
    </div>
  );
}
