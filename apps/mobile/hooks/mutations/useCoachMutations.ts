// @fit/mobile — the coach shell's mutations.
//
// Each one names what it makes stale by a `coachKeys` sub-tree. No retry: every
// one of these is a write the coach just pressed a button for, and a second
// attempt behind their back is how a slot gets cancelled twice.

import { useMutation, type UseMutationOptions } from '@tanstack/react-query';
import type {
  AdminServiceSession,
  AttendanceStatus,
  CreateServiceSessionInput,
  GetMemberResponse,
} from '@fit/types';

import {
  addMemberNote,
  bookSlotForMember,
  changeMyPassword,
  changeSlot,
  markAttendance,
  openSlot,
  type SlotAction,
} from '../../lib/api/coach';
import { getSessionSnapshot } from '../../lib/auth/token-store';
import { coachKeys } from '../../lib/coach-keys';
import { requireGymId, useMutationDeps, type MutationDeps } from './deps';

/** A slot changed: the agenda, the slot lists and the client counts are all stale. */
function slotChanged(deps: MutationDeps, action: string): void {
  const gymId = requireGymId(deps.gymId, action);
  void deps.queryClient.invalidateQueries({ queryKey: coachKeys.schedule(gymId) });
  void deps.queryClient.invalidateQueries({
    queryKey: [...coachKeys.root(gymId), 'clients'],
  });
}

export function openSlotMutationOptions(
  deps: MutationDeps,
): UseMutationOptions<AdminServiceSession, Error, CreateServiceSessionInput> {
  return {
    mutationKey: ['coach', 'openSlot'],
    retry: false,
    mutationFn: (input) => {
      requireGymId(deps.gymId, 'Opening a slot');
      return openSlot(input);
    },
    onSuccess: () => {
      slotChanged(deps, 'Opening a slot');
    },
  };
}

export function useOpenSlot() {
  return useMutation(openSlotMutationOptions(useMutationDeps()));
}

export function bookSlotMutationOptions(
  deps: MutationDeps,
): UseMutationOptions<AdminServiceSession, Error, { id: string; memberId: string }> {
  return {
    mutationKey: ['coach', 'bookSlot'],
    retry: false,
    mutationFn: (input) => {
      requireGymId(deps.gymId, 'Booking a member');
      return bookSlotForMember(input);
    },
    onSuccess: () => {
      slotChanged(deps, 'Booking a member');
    },
  };
}

export function useBookSlot() {
  return useMutation(bookSlotMutationOptions(useMutationDeps()));
}

export function changeSlotMutationOptions(
  deps: MutationDeps,
): UseMutationOptions<AdminServiceSession, Error, { id: string; action: SlotAction }> {
  return {
    mutationKey: ['coach', 'changeSlot'],
    retry: false,
    mutationFn: (input) => {
      requireGymId(deps.gymId, 'Changing a session');
      return changeSlot(input);
    },
    onSuccess: () => {
      slotChanged(deps, 'Changing a session');
    },
  };
}

export function useChangeSlot() {
  return useMutation(changeSlotMutationOptions(useMutationDeps()));
}

export interface MarkAttendanceInput {
  readonly id: string;
  readonly entries: readonly { bookingId: string; status: AttendanceStatus }[];
}

export function markAttendanceMutationOptions(
  deps: MutationDeps,
): UseMutationOptions<unknown, Error, MarkAttendanceInput> {
  return {
    mutationKey: ['coach', 'markAttendance'],
    retry: false,
    mutationFn: (input) => {
      requireGymId(deps.gymId, 'Marking attendance');
      return markAttendance(input);
    },
    onSuccess: () => {
      // The roster is the class detail, and recording attendance completes the
      // class, which the day's agenda shows.
      const gymId = requireGymId(deps.gymId, 'Marking attendance');
      void deps.queryClient.invalidateQueries({ queryKey: coachKeys.schedule(gymId) });
    },
  };
}

export function useMarkAttendance() {
  return useMutation(markAttendanceMutationOptions(useMutationDeps()));
}

export function addMemberNoteMutationOptions(
  deps: MutationDeps,
): UseMutationOptions<GetMemberResponse, Error, { id: string; body: string }> {
  return {
    mutationKey: ['coach', 'addMemberNote'],
    retry: false,
    mutationFn: (input) => {
      requireGymId(deps.gymId, 'Adding a note');
      return addMemberNote(input);
    },
    onSuccess: (member, input) => {
      // The answer IS the member with the new note in it: write it rather than
      // ask for it again.
      const gymId = requireGymId(deps.gymId, 'Adding a note');
      deps.queryClient.setQueryData(coachKeys.member(gymId, input.id), member);
    },
  };
}

export function useAddMemberNote() {
  return useMutation(addMemberNoteMutationOptions(useMutationDeps()));
}

/** Thrown when the device holds no refresh token to name the session to keep. */
export class MissingSessionError extends Error {
  constructor() {
    super('Changing the password needs a signed-in session on this device');
    this.name = 'MissingSessionError';
    Object.setPrototypeOf(this, MissingSessionError.prototype);
  }
}

export function changePasswordMutationOptions(): UseMutationOptions<
  { success: true },
  Error,
  { currentPassword: string; password: string }
> {
  return {
    mutationKey: ['coach', 'changePassword'],
    retry: false,
    mutationFn: (input) => {
      // The API keeps the session this token names and ends the others, so the
      // coach stays signed in here and is signed out everywhere else.
      const tokens = getSessionSnapshot();
      if (tokens === null) return Promise.reject(new MissingSessionError());
      return changeMyPassword({ ...input, refreshToken: tokens.refreshToken });
    },
  };
}

export function useChangePassword() {
  return useMutation(changePasswordMutationOptions());
}
