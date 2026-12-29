import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import { requestMemberPhotoUploadAction, setMemberPhotoAction } from '../actions';
import { MemberPhoto } from './member-photo';

vi.mock('../actions', () => ({
  requestMemberPhotoUploadAction: vi.fn(),
  setMemberPhotoAction: vi.fn(),
}));
vi.mock('@/lib/prepare-photo', () => ({
  preparePhoto: vi.fn(() => Promise.resolve(new Blob(['x'], { type: 'image/jpeg' }))),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const copy = en.admin.members.photo;

function show(photoUrl: string | null, canEdit = true) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MemberPhoto
        memberId="m-1"
        name="Ana Beridze"
        initials="AB"
        photoUrl={photoUrl}
        canEdit={canEdit}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /photo of Ana Beridze/ }));
}

function pickFile() {
  fireEvent.change(screen.getByLabelText(copy.upload, { selector: 'input' }), {
    target: { files: [new File(['x'], 'ana.png', { type: 'image/png' })] },
  });
}

describe('MemberPhoto', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue(new Response());
    vi.mocked(setMemberPhotoAction).mockResolvedValue({ ok: true, data: undefined });
    vi.mocked(requestMemberPhotoUploadAction).mockResolvedValue({
      ok: true,
      data: {
        key: 'g/memberphotos/a.jpg',
        url: 'https://r2/put',
        method: 'PUT',
        contentType: 'image/jpeg',
        contentLength: 1,
        expiresIn: 300,
        publicUrl: 'https://cdn/g/memberphotos/a.jpg',
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('only shows the photo large to staff who may not edit the member', () => {
    show('/ana.jpg', false);
    expect(screen.getByAltText('Ana Beridze')).toHaveAttribute('src', '/ana.jpg');
    expect(screen.queryByRole('button', { name: copy.remove })).not.toBeInTheDocument();
  });

  it('uploads a chosen file and saves it on the member', async () => {
    show(null);
    pickFile();
    await waitFor(() =>
      expect(setMemberPhotoAction).toHaveBeenCalledWith('m-1', 'https://cdn/g/memberphotos/a.jpg'),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://r2/put',
      expect.objectContaining({ method: 'PUT' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('says so and saves nothing when the upload fails', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 403 }));
    show(null);
    pickFile();
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.failed);
    expect(setMemberPhotoAction).not.toHaveBeenCalled();
  });

  it('removes the photo', async () => {
    show('/ana.jpg');
    fireEvent.click(screen.getByRole('button', { name: copy.remove }));
    await waitFor(() => expect(setMemberPhotoAction).toHaveBeenCalledWith('m-1', null));
  });

  it('explains when the camera cannot start', async () => {
    show(null);
    // jsdom has no camera, like a page the browser refuses one to.
    fireEvent.click(screen.getByRole('button', { name: copy.takePhoto }));
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.cameraBlocked);
  });
});
