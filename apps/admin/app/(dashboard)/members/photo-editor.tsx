'use client';

import { useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useTranslations } from 'next-intl';
import { Button } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { preparePhoto } from '@/lib/prepare-photo';
import { requestMemberPhotoUploadAction } from './actions';

const styles = stylex.create({
  root: { display: 'flex', flexDirection: 'column', gap: '0.75rem' },
  buttons: { display: 'flex', flexWrap: 'wrap', gap: '0.5rem' },
  glyph: { height: '1rem', width: '1rem' },
  video: {
    display: 'block',
    width: '100%',
    maxHeight: 'calc(75dvh - 11rem)',
    aspectRatio: '1',
    objectFit: 'cover',
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-background-muted)',
  },
  error: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
});

/** The computer's camera, live, until a picture is taken or it is cancelled. */
function Camera({
  onCapture,
  onCancel,
  onError,
}: {
  onCapture: (video: HTMLVideoElement) => void;
  onCancel: () => void;
  onError: () => void;
}) {
  const t = useTranslations('admin.members');
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const failed = useRef(onError);
  failed.current = onError;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());
    // `mediaDevices` is missing altogether on a page not served over https.
    Promise.resolve()
      .then(() =>
        navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 1280 } },
        }),
      )
      .then((opened) => {
        stream = opened;
        // Cancelled while the browser was still asking for permission.
        if (closed) stop();
        else if (videoRef.current) videoRef.current.srcObject = opened;
      })
      .catch(() => {
        if (!closed) failed.current();
      });
    return () => {
      closed = true;
      stop();
    };
  }, []);

  return (
    <>
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-label={t('photo.camera')}
        onLoadedData={() => setReady(true)}
        {...stylex.props(styles.video)}
      />
      <div {...stylex.props(styles.buttons)}>
        <Button
          variant="primary"
          size="inline"
          icon={<Icon name="camera" {...stylex.props(styles.glyph)} />}
          label={t('photo.capture')}
          disabled={!ready}
          onClick={() => videoRef.current && onCapture(videoRef.current)}
        />
        <Button size="inline" label={t('form.cancel')} onClick={onCancel} />
      </div>
    </>
  );
}

/**
 * Upload a member's photo from a file or the computer's camera, change it, remove it.
 * `children` is how the current photo is shown; the live camera takes its place.
 */
export function PhotoEditor({
  hasPhoto,
  onChange,
  onBusyChange,
  children,
}: {
  hasPhoto: boolean;
  /** Keep the uploaded photo (or none); answers with an error to show, if any. */
  onChange: (photoUrl: string | null) => Promise<string | null>;
  onBusyChange?: (busy: boolean) => void;
  children?: React.ReactNode;
}) {
  const t = useTranslations('admin.members');
  const inputRef = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<string | null>): Promise<void> {
    setError(null);
    setBusy(true);
    onBusyChange?.(true);
    try {
      setError(await work());
    } catch {
      setError(t('photo.failed'));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  async function save(source: Blob | HTMLVideoElement): Promise<string | null> {
    const fromCamera = !(source instanceof Blob);
    const photo = await preparePhoto(source, fromCamera).catch(() => null);
    if (fromCamera) setCamera(false);
    if (!photo) return t('photo.unreadable');
    const signed = await requestMemberPhotoUploadAction({
      contentType: photo.type,
      contentLength: photo.size,
    });
    if (!signed.ok) return signed.error;
    const { url, contentType, publicUrl } = signed.data;
    const put = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': contentType },
      body: photo,
    });
    if (!put.ok || !publicUrl) return t('photo.failed');
    return onChange(publicUrl);
  }

  return (
    <div {...stylex.props(styles.root)}>
      {camera ? (
        <Camera
          onCapture={(video) => void run(() => save(video))}
          onCancel={() => setCamera(false)}
          onError={() => {
            setCamera(false);
            setError(t('photo.cameraBlocked'));
          }}
        />
      ) : (
        <>
          {children}
          <div {...stylex.props(styles.buttons)}>
            <Button
              size="inline"
              icon={<Icon name="camera" {...stylex.props(styles.glyph)} />}
              label={t('photo.takePhoto')}
              disabled={busy}
              onClick={() => {
                setError(null);
                setCamera(true);
              }}
            />
            <Button
              size="inline"
              label={t(hasPhoto ? 'photo.change' : 'photo.upload')}
              loading={busy}
              onClick={() => inputRef.current?.click()}
            />
            {hasPhoto ? (
              <Button
                variant="ghost"
                size="inline"
                icon={<Icon name="trash" {...stylex.props(styles.glyph)} />}
                label={t('photo.remove')}
                disabled={busy}
                onClick={() => void run(() => onChange(null))}
              />
            ) : null}
          </div>
        </>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        aria-label={t('photo.upload')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared so that picking the same file again still counts as a change.
          event.target.value = '';
          if (file) void run(() => save(file));
        }}
      />
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
