import { usePushRegistration } from '../../components/notifications/use-push-registration';
import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useGymId } from '../../hooks/useActiveGym';
import { doorQueryKey, getMyDoor } from '../../lib/api/door';
import { DoorSheet } from '../../components/door/door-sheet';
import { Tabs } from 'expo-router/js-tabs';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { StackActions } from 'expo-router/react-navigation';
import { FloatingTabBar, type IconName, type TabItem } from '@fit/ui-mobile';

import { useAppFeatures } from '../../providers/AppFeaturesProvider';
import { useI18n } from '../../providers/I18nProvider';

/** The first tab shown on a cold launch into the shell. */
export const unstable_settings = { initialRouteName: 'home' };

/** The capsule's four TABS, in artboard order. Every one of them is a route. */
export const TAB_KEYS = ['home', 'classes', 'shop', 'profile'] as const;

export type TabKey = (typeof TAB_KEYS)[number];

/** An action, never a navigator route. */
export const DOOR_KEY = 'door';
export type CapsuleKey = TabKey | typeof DOOR_KEY;

/** The slot each tab draws. All four exist in the 60-glyph dictionary. */
const TAB_ICONS: Readonly<Record<TabKey, IconName>> = {
  home: 'home',
  classes: 'calendar',
  shop: 'bag',
  profile: 'user',
};

/**
 * Which tab a navigator route belongs to, or `null` for a route that is not a
 * tab at all.
 *
 * Matches on the FIRST path segment, so it is stable across the shape a tab
 * happens to have today: `profile` is a directory with a nested stack, so its
 * route name is `profile`, but a directory WITHOUT a `_layout` yields
 * `classes/index` and `classes/[id]` as two sibling routes. C3 converts those
 * to stacks; this function does not need to change when it does, and does not
 * break in the window before it happens.
 *
 * Exported for `_layout.test.tsx` — the alternative is asserting it through a
 * mounted navigator, which is how the deleted app's route table ended up
 * untested.
 */
export function tabKeyForRouteName(routeName: string): TabKey | null {
  const head = routeName.split('/')[0];
  if (head === undefined) return null;
  return (TAB_KEYS as readonly string[]).includes(head) ? (head as TabKey) : null;
}

/**
 * A tab's own stack, if it has one — `classes`, `shop` and `profile` are
 * directories with a `_layout`, `home` is a single file and never has one.
 *
 * The tab navigator's route carries the nested navigator's state once that
 * navigator has mounted; `key` is what a targeted action is addressed to, and
 * `index > 0` is "there is something pushed on top of the root".
 */
function nestedStackToReset(route: { state?: { key?: string; index?: number } }): string | null {
  const nested = route.state;
  if (!nested?.key) return null;
  return (nested.index ?? 0) > 0 ? nested.key : null;
}

/** The floating capsule, wired to the navigator. Mounted ONCE, here. */
export function AppTabBar({ state, navigation }: BottomTabBarProps) {
  const { t } = useI18n();
  const features = useAppFeatures();
  const gymId = useGymId();
  const client = useQueryClient();
  const [doorOpen, setDoorOpen] = useState(false);
  // A server from before this feature omits the flag altogether; only an
  // explicit `false` (the gym switched it off, or settings have not arrived)
  // hides the action.
  const doorEnabled = (features as { doorOpening?: boolean }).doorOpening !== false;
  const visibility = useQuery({
    queryKey: doorQueryKey(gymId ?? ''),
    queryFn: ({ signal }) => getMyDoor(signal),
    enabled: Boolean(gymId) && doorEnabled,
    retry: false,
    staleTime: 0,
  });
  // The item shows whenever the gym's app has the feature on, so a member can
  // find it before the turnstile is connected; the sheet says when the door is
  // not available and keeps its control locked. Cached data remains present
  // during focus refetches (and offline failures); `undefined` is "not known yet".
  const doorVisible = Boolean(gymId && doorEnabled);
  const doorAvailable = visibility.isError ? false : visibility.data?.visible;
  useFocusEffect(
    useCallback(() => {
      if (gymId && doorEnabled) {
        void client.invalidateQueries({ queryKey: doorQueryKey(gymId) });
      }
    }, [client, gymId, doorEnabled]),
  );

  const current = state.routes[state.index]?.name ?? '';
  // Falls back to `home`: an unrecognised route (a stray screen a later stage
  // adds under `(tabs)`) should leave the capsule showing a real tab rather
  // than none at all.
  const activeKey: TabKey = tabKeyForRouteName(current) ?? 'home';

  // Third of five, which is the artboards' own order (`mobile-home-v2.tsx:481`)
  // and the only position that reads as an action rather than a destination.
  const items: readonly TabItem<CapsuleKey>[] = [
    { key: 'home', icon: TAB_ICONS.home, accessibilityLabel: t('common.nav.home') },
    { key: 'classes', icon: TAB_ICONS.classes, accessibilityLabel: t('common.nav.classes') },
    {
      key: DOOR_KEY,
      icon: 'lock',
      accessibilityLabel: t('member.mobile.door.open'),
      // The whole point: the bar hands this straight back and does not touch
      // the navigator. Without it the press would look for a `door` route under
      // `(tabs)`, find none, and do nothing at all.
      intercept: true,
    },
    { key: 'shop', icon: TAB_ICONS.shop, accessibilityLabel: t('common.nav.shop') },
    { key: 'profile', icon: TAB_ICONS.profile, accessibilityLabel: t('common.nav.profile') },
  ];

  return (
    <>
      <FloatingTabBar
        testID="tab"
        items={items.filter(({ key }) =>
          key === DOOR_KEY ? doorVisible : key === 'home' || key === 'profile' || features[key],
        )}
        activeKey={activeKey}
        accessibilityLabel={t('member.shell.primaryNav')}
        // ====================================================================
        // A TAB PRESS ALWAYS LANDS ON THE TAB'S ROOT.
        //
        // `navigation.navigate(name)` alone restores whatever the tab was left
        // showing. Open Profile → My bookings, go to Home, come back to
        // Profile, and you are on My bookings with no way back to the profile
        // root — the capsule is the only affordance and it has just been used.
        // Same shape on Classes (`classes/[id]`) and Shop (`shop/product/[id]`).
        //
        // Two parts, and both are needed:
        //
        // 1. EMIT `tabPress`. The custom bar replaced react-navigation's own,
        //    and this event went with it — which is why even RE-TAPPING the
        //    open tab did nothing. `createNativeStackNavigator` listens for it
        //    and pops a FOCUSED stack to its root; so does `useScrollToTop` for
        //    a list. Emitting restores both, and `canPreventDefault` keeps the
        //    door open for a screen that must veto (an unsaved form).
        //
        // 2. POP THE TARGET STACK OURSELVES. The built-in listener only fires
        //    for the stack that is already focused, so it does not cover the
        //    switch-away-and-return case above. A targeted `popToTop` does, and
        //    is a no-op when the stack is already at its root.
        //
        // NOT `unmountOnBlur`: it would also reset the tab's query cache and
        // scroll position, so every return to a tab would re-fetch and jump.
        // Popping the stack is the smaller hammer, and the one iOS uses.
        // ====================================================================
        onSelect={(key, item) => {
          // THE INTERCEPTING ITEM SHORT-CIRCUITS EVERYTHING BELOW, and it is read
          // off the item rather than compared against `DOOR_KEY`: the flag is what
          // says "this one does not navigate", and a key comparison here would be
          // a second place to keep in sync with the array above.
          if (item.intercept) {
            // No `tabPress`, no `popToTop`, no `navigate` — the open tab stays
            // open and stays selected underneath the modal, which is what makes
            // this an action and not a fifth destination.
            if (doorVisible) setDoorOpen(true);
            return;
          }

          const target = state.routes.find((route) => tabKeyForRouteName(route.name) === key);
          if (!target) return;

          const event = navigation.emit({
            type: 'tabPress',
            target: target.key,
            canPreventDefault: true,
          });
          if (event.defaultPrevented) return;

          const stackKey = nestedStackToReset(target);
          if (stackKey) {
            navigation.dispatch({ ...StackActions.popToTop(), target: stackKey });
          }
          navigation.navigate(target.name);
        }}
      />
      {gymId ? (
        <DoorSheet
          key={gymId}
          gymId={gymId}
          available={doorAvailable}
          open={doorOpen && doorVisible}
          onClose={() => setDoorOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * The tab navigator.
 *
 * No `<Tabs.Screen>` children: the routes come from the file system, and
 * naming them here would pin a shape that is about to change — `classes/` and
 * `shop/` are directories with no `_layout` yet, so their route names are
 * `classes/index` and `shop/index` until C3 gives each one a stack. The
 * capsule reads the head segment ({@link tabKeyForRouteName}), so it is
 * correct both before and after that lands.
 */
export default function TabsLayout() {
  usePushRegistration();
  return (
    <Tabs
      screenOptions={{ headerShown: false }}
      // Replaces react-navigation's bar entirely. The deleted repo shipped TWO
      // tab bars because a local kit grew one beside the shared one; there is
      // exactly one `FloatingTabBar` mount in this app, and it is this line.
      tabBar={(props: BottomTabBarProps) => <AppTabBar {...props} />}
    />
  );
}
