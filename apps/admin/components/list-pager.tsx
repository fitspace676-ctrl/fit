'use client';

import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Button } from '@fit/ui-kit';

const styles = stylex.create({
  row: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  count: { fontVariantNumeric: 'tabular-nums' },
  buttons: { display: 'flex', gap: '0.5rem' },
});

/**
 * The pager of a list held in state rather than the URL: the till's products and
 * members, where navigating would interrupt the sale, and a member's messages. It
 * counts pages, not rows, because a page of products shows one tile per size and a
 * row range would not match the tiles. Renders nothing for a single page.
 */
export function ListPager({
  page,
  pageCount,
  onPage,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('admin.listPager');
  if (!(pageCount > 1)) return null;

  return (
    <nav aria-label={t('label')} {...stylex.props(styles.row)}>
      <span aria-live="polite" {...stylex.props(styles.count)}>
        {t('page', { page, pageCount })}
      </span>
      <div {...stylex.props(styles.buttons)}>
        <Button
          variant="secondary"
          size="card"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
          label={t('previous')}
        />
        <Button
          variant="secondary"
          size="card"
          onClick={() => onPage(page + 1)}
          disabled={page >= pageCount}
          label={t('next')}
        />
      </div>
    </nav>
  );
}
