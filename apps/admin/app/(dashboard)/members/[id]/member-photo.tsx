'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import * as stylex from '@stylexjs/stylex';
import { useTranslations } from 'next-intl';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Icon } from '@/components/ui';
import { DialogHeader } from '@/components/ui/dialog-header';
import { setMemberPhotoAction } from '../actions';
import { PhotoEditor } from '../photo-editor';

const styles = stylex.create({
  button: {
    position: 'relative',
    flexShrink: 0,
    height: '4rem',
    width: '4rem',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent-muted)',
    fontFamily: 'inherit',
    fontSize: '1.25rem',
    fontWeight: 600,
    color: 'var(--color-text-accent)',
    outlineOffset: '2px',
    outline: { default: null, ':focus-visible': '2px solid var(--color-accent)' },
  },
  viewable: { cursor: 'zoom-in' },
  editable: { cursor: 'pointer' },
  thumb: {
    display: 'block',
    height: '100%',
    width: '100%',
    objectFit: 'cover',
    borderRadius: 'var(--radius-full)',
  },
  badge: {
    position: 'absolute',
    insetInlineEnd: '-0.25rem',
    bottom: '-0.25rem',
    display: 'grid',
    placeItems: 'center',
    height: '1.625rem',
    width: '1.625rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
    boxShadow: '0 0 0 3px var(--color-background-card)',
  },
  badgeGlyph: { height: '0.875rem', width: '0.875rem' },
  body: { display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem' },
  full: {
    display: 'block',
    width: '100%',
    maxHeight: 'calc(75dvh - 11rem)',
    borderRadius: 'var(--radius-container)',
    objectFit: 'contain',
  },
});

/**
 * The member's photo in the page header. A click shows it large, so staff can see who
 * it is; staff who may edit the member also add, change or remove it there.
 */
export function MemberPhoto({
  memberId,
  name,
  initials,
  photoUrl,
  canEdit,
}: {
  memberId: string;
  name: string;
  /** Shown while there is no photo. */
  initials: string;
  photoUrl: string | null;
  canEdit: boolean;
}) {
  const t = useTranslations('admin.members');
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const full = photoUrl ? <img src={photoUrl} alt={name} {...stylex.props(styles.full)} /> : null;

  return (
    <>
      <button
        type="button"
        aria-label={t(photoUrl ? 'photo.enlarge' : 'photo.add', { name })}
        onClick={() => setOpen(true)}
        {...stylex.props(styles.button, photoUrl ? styles.viewable : styles.editable)}
      >
        {photoUrl ? <img src={photoUrl} alt="" {...stylex.props(styles.thumb)} /> : initials}
        {canEdit ? (
          <span aria-hidden {...stylex.props(styles.badge)}>
            <Icon name="camera" {...stylex.props(styles.badgeGlyph)} />
          </span>
        ) : null}
      </button>
      <Dialog
        isOpen={open}
        onOpenChange={setOpen}
        purpose="info"
        aria-label={name}
        width="32rem"
        padding={0}
      >
        {/* Mounted only while open, so closing it also switches the camera off. */}
        {open ? (
          <div {...stylex.props(styles.body)}>
            <DialogHeader title={name} hasDivider={false} onOpenChange={setOpen} />
            {canEdit ? (
              <PhotoEditor
                hasPhoto={photoUrl !== null}
                onChange={async (next) => {
                  const result = await setMemberPhotoAction(memberId, next);
                  if (!result.ok) return result.error;
                  router.refresh();
                  return null;
                }}
              >
                {full}
              </PhotoEditor>
            ) : (
              full
            )}
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
