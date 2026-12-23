import { Stack } from 'expo-router';

// A deep link or push straight to a sub screen still has the menu under it, so
// Back stays inside Profile instead of jumping to the Today tab.
export const unstable_settings = { initialRouteName: 'index' };

export default function CoachProfileLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
