// App Flow §1 entry gate, as pure functions so the routing rules are unit-tested.
import { isStaff } from '../../shared/enums';
import type { MeState } from './api';

/**
 * What a page needs before it renders:
 * - `signed_out`: login screen
 * - `pending` / `rejected`: the access status screens
 * - `privacy`: approved but hasn't acknowledged the privacy notice
 * - `onboarding`: approved but not yet onboarded
 * - `onboarded`: any onboarded role; `member` / `staff`: that only (others get a 403 page). Staff = adviser or admin.
 * - `event_editor`: staff, or a lead whose role creates events (others get a 403 page)
 * - `route`: never renders; sends everyone to their home (used by `/`)
 */
export type GateRequirement = 'signed_out' | 'pending' | 'rejected' | 'privacy' | 'onboarding' | 'onboarded' | 'member' | 'staff' | 'event_editor' | 'route';

export type GateDecision = { kind: 'render' } | { kind: 'redirect'; to: string } | { kind: 'forbidden' };

type GateState = 'signed_out' | 'pending' | 'rejected' | 'privacy' | 'onboarding' | 'member' | 'staff';

function stateOf(s: MeState): GateState {
  if (s.kind === 'signed_out') return 'signed_out';
  const { me } = s;
  if (me.accessStatus === 'rejected') return 'rejected';
  if (me.accessStatus !== 'approved' || !me.member) return 'pending';
  // Before onboarding (consent before collection), and once for anyone onboarded before the notice existed.
  if (!me.privacyAcked) return 'privacy';
  if (!me.onboarded) return 'onboarding';
  return isStaff(me.member.role) ? 'staff' : 'member';
}

const HOME: Record<GateState, string> = {
  signed_out: '/login/',
  pending: '/access/pending/',
  rejected: '/access/rejected/',
  privacy: '/privacy/',
  onboarding: '/onboarding/',
  member: '/me/',
  staff: '/dashboard/',
};

export function homeFor(s: MeState): string {
  return HOME[stateOf(s)];
}

export function gateDecision(s: MeState, req: GateRequirement): GateDecision {
  const state = stateOf(s);
  const home = { kind: 'redirect', to: HOME[state] } as const;
  switch (req) {
    case 'route':
      return home;
    case 'onboarded':
      return state === 'member' || state === 'staff' ? { kind: 'render' } : home;
    case 'onboarding':
      if (state === 'onboarding') return { kind: 'render' };
      // Just finished onboarding (App Flow §2): straight to the schedule if the active term still needs one.
      if (state === 'member' && s.kind === 'signed_in' && s.me.activeTerm && !s.me.scheduleSubmitted) return { kind: 'redirect', to: '/me/schedule/' };
      return home;
    case 'event_editor':
      if (state === 'staff' || (state === 'member' && s.kind === 'signed_in' && s.me.access.canCreateEvents)) return { kind: 'render' };
      return state === 'member' ? { kind: 'forbidden' } : home;
    case 'member':
    case 'staff':
      if (state === req) return { kind: 'render' };
      return state === 'member' || state === 'staff' ? { kind: 'forbidden' } : home;
    default:
      return state === req ? { kind: 'render' } : home;
  }
}
