import { useState } from 'react';
import { View } from 'react-native';
import { Button, TextField, spacing, useToast } from '@fit/ui-mobile';
import { CoachNote, CoachScreen } from '../../../components/coach/ui';
import { ProfilePhoto } from '../../../components/profile/profile-photo';
import {
  toDraft,
  draftErrors,
  isValidDraft,
  profilePatch,
  NAME_MAX,
  PHONE_MAX,
  profileErrorKey,
  type ProfileDraft,
} from '../../../components/profile/profile-form';
import { useMyProfile } from '../../../hooks/queries/useAccount';
import { useUpdateMyProfile } from '../../../hooks/mutations/useAccountMutations';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachEditProfile() {
  const { t } = useI18n();
  const toast = useToast();
  const query = useMyProfile();
  const mutation = useUpdateMyProfile();
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const profile = query.data?.profile;
  const values = draft ?? toDraft(profile);
  const errors = draftErrors(values, profile);
  const nameError = !showErrors
    ? undefined
    : errors.name === 'cleared'
      ? t('member.profile.mobile.edit.nameRequired')
      : errors.name === 'tooLong'
        ? t('member.profile.mobile.edit.nameTooLong', { max: NAME_MAX })
        : undefined;
  const phoneError =
    showErrors && errors.phone === 'tooLong'
      ? t('member.profile.mobile.edit.phoneTooLong', { max: PHONE_MAX })
      : undefined;
  return (
    <CoachScreen
      title={t('coach.profile.editTitle')}
      subtitle={t('coach.profile.edit')}
      testID="coach-profile-edit-screen"
      back="/coach/profile"
      loading={query.isPending}
      error={query.error}
      refreshing={query.isRefetching}
      onRefresh={() => {
        void query.refetch();
      }}
    >
      <View style={{ alignItems: 'center' }}>
        <ProfilePhoto name={profile?.name ?? ''} photoUrl={profile?.photoUrl} />
      </View>
      <View style={{ gap: spacing[3] }}>
        <TextField
          testID="coach-profile-name"
          label={t('member.profile.mobile.edit.name')}
          value={values.name}
          maxLength={NAME_MAX}
          {...(nameError ? { error: nameError } : {})}
          autoComplete="name"
          onChangeText={(name) => setDraft({ ...values, name })}
        />
        <TextField
          testID="coach-profile-phone"
          label={t('coach.profile.phone')}
          value={values.phone}
          maxLength={PHONE_MAX}
          keyboardType="phone-pad"
          {...(phoneError ? { error: phoneError } : {})}
          autoComplete="tel"
          onChangeText={(phone) => setDraft({ ...values, phone })}
        />
      </View>
      {mutation.error ? <CoachNote>{t(profileErrorKey(mutation.error))}</CoachNote> : null}
      <Button
        testID="coach-profile-save"
        label={t('coach.profile.save')}
        busy={mutation.isPending}
        onPress={() => {
          if (!isValidDraft(values, profile)) {
            setShowErrors(true);
            return;
          }
          setShowErrors(false);
          const patch = profilePatch(values, profile);
          if (!patch) {
            toast.info(t('member.profile.mobile.edit.noChanges'));
            return;
          }
          mutation.mutate(patch, {
            onSuccess: (response) => {
              setDraft(toDraft(response.profile));
              toast.success(t('coach.profile.saved'));
            },
          });
        }}
      />
    </CoachScreen>
  );
}
