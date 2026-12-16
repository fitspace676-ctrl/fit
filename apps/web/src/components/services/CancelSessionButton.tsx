'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Banner, Button, Dialog } from '@/src/components/ui/kit';
import { useRouter } from '@/src/i18n/navigation';
import { cancelServiceSessionAction } from '@/app/actions/service-sessions';

/** Give up a session booked on a pack: the slot reopens and the session is kept. */
export function CancelSessionButton({ sessionId, when }: { sessionId: string; when: string }) {
  const t = useTranslations('services.mine.cancel');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  function cancel(): void {
    setFailed(false);
    startTransition(async () => {
      const result = await cancelServiceSessionAction(sessionId);
      if (result.ok) {
        setOpen(false);
        router.refresh();
      } else {
        setFailed(true);
      }
    });
  }

  return (
    <>
      <Button
        variant="secondary"
        size="inline"
        label={t('action')}
        onClick={() => {
          setFailed(false);
          setOpen(true);
        }}
      />
      {open ? (
        <Dialog
          open
          onClose={() => setOpen(false)}
          dismissible={!pending}
          title={t('title')}
          description={t('body', { when })}
          actions={
            <>
              <Button
                variant="secondary"
                size="card"
                label={t('keep')}
                onClick={() => setOpen(false)}
                disabled={pending}
              />
              <Button
                variant="primary"
                size="card"
                label={t('confirm')}
                onClick={cancel}
                disabled={pending}
              />
            </>
          }
        >
          {failed ? <Banner tone="error">{t('error')}</Banner> : null}
        </Dialog>
      ) : null}
    </>
  );
}
