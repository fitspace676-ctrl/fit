import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { coachKeys } from '../../lib/coach-keys';
import {
  bookSlotMutationOptions,
  openSlotMutationOptions,
  changeSlotMutationOptions,
  markAttendanceMutationOptions,
  changePasswordMutationOptions,
} from './useCoachMutations';

interface Callbacks {
  onSuccess?: () => void;
  mutationFn?: (input: unknown) => Promise<unknown>;
}
describe('coach mutation policy', () => {
  it('refreshes schedules and client totals after every slot change', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    for (const build of [
      bookSlotMutationOptions,
      openSlotMutationOptions,
      changeSlotMutationOptions,
    ]) {
      invalidate.mockClear();
      const options = build({ gymId: 'gym-1', queryClient: client });
      expect(options.retry).toBe(false);
      (options as unknown as Callbacks).onSuccess?.();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: coachKeys.schedule('gym-1') });
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: [...coachKeys.root('gym-1'), 'clients'],
      });
    }
  });
  it('refreshes the roster when attendance changes', () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    const options = markAttendanceMutationOptions({ gymId: 'gym-1', queryClient: client });
    (options as unknown as Callbacks).onSuccess?.();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: coachKeys.schedule('gym-1') });
  });
  it('refuses writes before a tenant is available', () => {
    const options = bookSlotMutationOptions({
      gymId: null,
      queryClient: new QueryClient(),
    }) as unknown as Callbacks;
    expect(() => options.mutationFn?.({ id: 'slot-1', memberId: 'member-1' })).toThrow();
  });
  it('does not retry a password change', () => {
    expect(changePasswordMutationOptions().retry).toBe(false);
  });
});
