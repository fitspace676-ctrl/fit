import { useState } from 'react';
import { Button, TextField, Text, useToast } from '@fit/ui-mobile';
import { CoachScreen } from '../../../components/coach/ui';
import { ProfilePhoto } from '../../../components/profile/profile-photo';
import {
  toDraft,
  isValidDraft,
  profilePatch,
  NAME_MAX,
  PHONE_MAX,
  profileErrorKey,
} from '../../../components/profile/profile-form';
import { useMyProfile } from '../../../hooks/queries/useAccount';
import { useUpdateMyProfile } from '../../../hooks/mutations/useAccountMutations';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachEditProfile() {
  const { t } = useI18n();
  const toast = useToast();
  const query = useMyProfile();
  const mutation = useUpdateMyProfile();
  const [draft, setDraft] = useState<ReturnType<typeof toDraft> | null>(null);
  const [invalid, setInvalid] = useState(false);
  const profile = query.data?.profile;
  const values = draft ?? toDraft(profile);
  return (
    <CoachScreen
      title={t('coach.profile.edit')}
      back
      loading={query.isPending}
      error={query.error}
      refreshing={query.isRefetching}
      onRefresh={() => {
        void query.refetch();
      }}
    >
      <ProfilePhoto name={profile?.name ?? ''} photoUrl={profile?.photoUrl} />
      <TextField
        label={t('member.profile.mobile.edit.name')}
        value={values.name}
        maxLength={NAME_MAX}
        onChangeText={(name) => setDraft({ ...values, name })}
      />
      <TextField
        label={t('coach.profile.phone')}
        value={values.phone}
        maxLength={PHONE_MAX}
        keyboardType="phone-pad"
        onChangeText={(phone) => setDraft({ ...values, phone })}
      />
      {invalid ? <Text>{t('member.profile.mobile.edit.nameRequired')}</Text> : null}
      {mutation.error ? <Text>{t(profileErrorKey(mutation.error))}</Text> : null}
      <Button
        label={t('coach.profile.save')}
        busy={mutation.isPending}
        onPress={() => {
          if (!isValidDraft(values, profile)) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          const patch = profilePatch(values, profile);
          if (!patch) {
            toast.info(t('member.profile.mobile.edit.noChanges'));
            return;
          }
          mutation.mutate(patch, {
            onSuccess: () => {
              setDraft(null);
              toast.success(t('coach.profile.saved'));
            },
          });
        }}
      />
    </CoachScreen>
  );
}
