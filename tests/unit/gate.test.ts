import { describe, expect, it } from 'vitest';
import { gateDecision, homeFor, type GateRequirement } from '../../src/lib/gate';
import type { MeState } from '../../src/lib/api';
import type { MeResponse } from '../../shared/api';
import type { Role } from '../../shared/enums';

function me(over: Partial<MeResponse> & { role?: Role } = {}): MeState {
  const { role = 'member', ...rest } = over;
  return {
    kind: 'signed_in',
    me: {
      user: { id: 'u', email: 'a@umindanao.edu.ph', name: 'A', image: null },
      accessStatus: 'approved',
      accessRerequestAt: null,
      onboarded: true,
      privacyAcked: true,
      member: { id: 1, email: 'a@umindanao.edu.ph', role, status: 'active' } as MeResponse['member'],
      access: { staff: role !== 'member', roles: [], canCreateEvents: role !== 'member', eventTagIds: [] },
      activeTerm: null,
      scheduleSubmitted: true,
      ...rest,
    },
  };
}

// App Flow §1
describe('homeFor', () => {
  it.each<[string, MeState, string]>([
    ['no session', { kind: 'signed_out' }, '/login/'],
    ['pending', me({ accessStatus: 'pending', member: null, onboarded: false }), '/access/pending/'],
    ['rejected', me({ accessStatus: 'rejected', member: null, onboarded: false }), '/access/rejected/'],
    ['approved, notice not acknowledged', me({ onboarded: false, privacyAcked: false }), '/privacy/'],
    ['approved, not onboarded', me({ onboarded: false }), '/onboarding/'],
    ['onboarded before the notice existed', me({ privacyAcked: false }), '/privacy/'],
    ['member', me(), '/me/'],
    ['adviser', me({ role: 'adviser' }), '/dashboard/'],
    ['admin', me({ role: 'admin' }), '/dashboard/'],
  ])('%s → %s', (_label, state, route) => {
    expect(homeFor(state)).toBe(route);
  });
});

// App Flow §2: onboarding "then redirect to /me/schedule". The form unmounts when `me` refreshes, so the gate does it.
describe('leaving onboarding', () => {
  const term = { id: 1, name: 'T', startDate: '2026-08-01', endDate: '2026-12-15', isActive: true };
  it.each<[string, MeState, string]>([
    ['member, schedule missing', me({ activeTerm: term, scheduleSubmitted: false }), '/me/schedule/'],
    ['member, schedule submitted', me({ activeTerm: term }), '/me/'],
    ['member, no active term', me({ scheduleSubmitted: false }), '/me/'],
    ['adviser', me({ role: 'adviser', activeTerm: term, scheduleSubmitted: false }), '/dashboard/'],
  ])('%s → %s', (_label, state, to) => {
    expect(gateDecision(state, 'onboarding')).toEqual({ kind: 'redirect', to });
  });
});

describe('gateDecision', () => {
  const cases: [string, MeState, GateRequirement, ReturnType<typeof gateDecision>][] = [
    ['member page, member', me(), 'member', { kind: 'render' }],
    ['adviser page, adviser', me({ role: 'adviser' }), 'staff', { kind: 'render' }],
    ['staff page, admin', me({ role: 'admin' }), 'staff', { kind: 'render' }],
    ['adviser page, member → 403', me(), 'staff', { kind: 'forbidden' }],
    ['any page, adviser', me({ role: 'adviser' }), 'onboarded', { kind: 'render' }],
    ['adviser page, signed out → login', { kind: 'signed_out' }, 'staff', { kind: 'redirect', to: '/login/' }],
    ['adviser page, pending → pending', me({ accessStatus: 'pending', member: null }), 'staff', { kind: 'redirect', to: '/access/pending/' }],
    ['member page, not onboarded → onboarding', me({ onboarded: false }), 'member', { kind: 'redirect', to: '/onboarding/' }],
    ['pending page, pending', me({ accessStatus: 'pending', member: null }), 'pending', { kind: 'render' }],
    ['pending page, approved member → home', me(), 'pending', { kind: 'redirect', to: '/me/' }],
    ['login page, signed out', { kind: 'signed_out' }, 'signed_out', { kind: 'render' }],
    ['login page, adviser → dashboard', me({ role: 'adviser' }), 'signed_out', { kind: 'redirect', to: '/dashboard/' }],
    ['onboarding page, not onboarded', me({ onboarded: false }), 'onboarding', { kind: 'render' }],
    ['onboarding page, onboarded → home', me(), 'onboarding', { kind: 'redirect', to: '/me/' }],
    ['privacy page, not acknowledged', me({ onboarded: false, privacyAcked: false }), 'privacy', { kind: 'render' }],
    ['onboarding page, not acknowledged → privacy', me({ onboarded: false, privacyAcked: false }), 'onboarding', { kind: 'redirect', to: '/privacy/' }],
    ['adviser page, existing adviser not acknowledged → privacy', me({ role: 'adviser', privacyAcked: false }), 'staff', { kind: 'redirect', to: '/privacy/' }],
    ['privacy page, acknowledged → onboarding', me({ onboarded: false }), 'privacy', { kind: 'redirect', to: '/onboarding/' }],
    ['router page (/), adviser → dashboard', me({ role: 'adviser' }), 'route', { kind: 'redirect', to: '/dashboard/' }],
    ['event form, admin', me({ role: 'admin' }), 'event_editor', { kind: 'render' }],
    ['event form, lead who creates events', me({ access: { staff: false, roles: [{ id: 1, name: 'Lead' }], canCreateEvents: true, eventTagIds: [3] } }), 'event_editor', { kind: 'render' }],
    ['event form, member → 403', me(), 'event_editor', { kind: 'forbidden' }],
    ['event form, signed out → login', { kind: 'signed_out' }, 'event_editor', { kind: 'redirect', to: '/login/' }],
  ];
  it.each(cases)('%s', (_label, state, req, expected) => {
    expect(gateDecision(state, req)).toEqual(expected);
  });
});
