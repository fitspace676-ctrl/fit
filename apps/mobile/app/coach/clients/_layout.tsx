import { Stack } from 'expo-router';

// A member page opened from a link or another tab still has the list under it.
export const unstable_settings = { initialRouteName: 'index' };

export default function ClientsLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
