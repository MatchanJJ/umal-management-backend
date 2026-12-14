import { describe, expect, it } from 'vitest';
import { canSee, eventCan, STAFF_POWERS, type Powers } from '../../server/services/permissions';

const AMB = 1;
const PROD = 2;
const VIDEO = 10;
const PHOTO = 11;
// Production Lead: any Production shift; Ambassadors shifts on video shoots, with attendance only there.
const lead: Powers = {
  staff: false,
  rules: [
    { teamId: PROD, tagId: null, attendance: false },
    { teamId: AMB, tagId: VIDEO, attendance: true },
  ],
};
const event = (tags: number[]) => ({
  tags: tags.map((id) => ({ id })),
  shifts: [
    { id: 100, teamId: AMB },
    { id: 200, teamId: PROD },
    { id: 300, teamId: null },
  ],
});

describe('eventCan', () => {
  it('staff_can_do_everything_on_every_shift', () => {
    expect(eventCan(STAFF_POWERS, event([]))).toEqual({ edit: true, staffShiftIds: [100, 200, 300], attendanceShiftIds: [100, 200, 300] });
  });

  it('a_null_tag_rule_covers_its_team_on_any_event', () => {
    expect(eventCan(lead, event([])).staffShiftIds).toEqual([200]);
  });

  it('a_tag_rule_covers_its_team_only_on_events_with_that_tag', () => {
    expect(eventCan(lead, event([VIDEO])).staffShiftIds).toEqual([100, 200]);
    expect(eventCan(lead, event([PHOTO])).staffShiftIds).toEqual([200]);
  });

  it('attendance_needs_a_covering_rule_from_a_role_with_attendance', () => {
    expect(eventCan(lead, event([VIDEO])).attendanceShiftIds).toEqual([100]);
    expect(eventCan(lead, event([])).attendanceShiftIds).toEqual([]);
  });

  it('plain_members_and_leads_cannot_edit', () => {
    expect(eventCan({ staff: false, rules: [] }, event([VIDEO]))).toEqual({ edit: false, staffShiftIds: [], attendanceShiftIds: [] });
    expect(eventCan(lead, event([VIDEO])).edit).toBe(false);
  });
});

describe('canSee', () => {
  const can = (staffShiftIds: number[]) => ({ edit: false, staffShiftIds, attendanceShiftIds: [] });
  it('members_see_published_and_completed_only', () => {
    expect(['draft', 'published', 'completed', 'cancelled'].filter((status) => canSee(lead, { status, can: can([]) }))).toEqual(['published', 'completed']);
  });
  it('leads_also_see_drafts_they_can_staff_but_never_cancelled', () => {
    expect(canSee(lead, { status: 'draft', can: can([1]) })).toBe(true);
    expect(canSee(lead, { status: 'cancelled', can: can([1]) })).toBe(false);
    expect(canSee(STAFF_POWERS, { status: 'cancelled', can: can([]) })).toBe(true);
  });
});
