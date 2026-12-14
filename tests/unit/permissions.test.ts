import { describe, expect, it } from 'vitest';
import { canSee, coversTags, eventCan, STAFF_POWERS, type Powers } from '../../server/services/permissions';

const AMB = 1;
const PROD = 2;
const VIDEO = 10;
const PHOTO = 11;
const SHOOT = 12;
// Production Lead: any Production shift, with AssignAI there; Ambassadors shifts on video shoots, with attendance only there.
// Two roles may create events: one with video shoots and shoots, one with photoshoots.
const lead: Powers = {
  staff: false,
  rules: [
    { teamId: PROD, tagId: null, attendance: false, assignai: true },
    { teamId: AMB, tagId: VIDEO, attendance: true, assignai: false },
  ],
  eventTagSets: [[VIDEO, SHOOT], [PHOTO]],
};
const NONE: Powers = { staff: false, rules: [], eventTagSets: [] };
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
    expect(eventCan(STAFF_POWERS, event([]))).toEqual({ edit: true, staffShiftIds: [100, 200, 300], attendanceShiftIds: [100, 200, 300], aiShiftIds: [100, 200, 300] });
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

  it('assignai_needs_a_covering_rule_from_a_role_with_assignai', () => {
    expect(eventCan(lead, event([VIDEO])).aiShiftIds).toEqual([200]);
    expect(eventCan(lead, event([])).aiShiftIds).toEqual([200]);
  });

  it('plain_members_cannot_do_anything', () => {
    expect(eventCan(NONE, event([VIDEO]))).toEqual({ edit: false, staffShiftIds: [], attendanceShiftIds: [], aiShiftIds: [] });
  });

  it('a_lead_edits_events_whose_tags_one_role_covers', () => {
    expect(eventCan(lead, event([VIDEO])).edit).toBe(true);
    expect(eventCan(lead, event([])).edit).toBe(false);
  });
});

describe('coversTags', () => {
  it('needs_at_least_one_tag_all_from_one_role', () => {
    expect(coversTags(lead, [VIDEO, SHOOT])).toBe(true);
    expect(coversTags(lead, [PHOTO])).toBe(true);
    expect(coversTags(lead, [])).toBe(false);
    expect(coversTags(lead, [VIDEO, 99])).toBe(false); // a tag outside their set: not theirs to edit
    expect(coversTags(lead, [VIDEO, PHOTO])).toBe(false); // two roles, neither covers both
    expect(coversTags(NONE, [VIDEO])).toBe(false);
  });
  it('staff_cover_anything_even_no_tags', () => {
    expect(coversTags(STAFF_POWERS, [])).toBe(true);
  });
});

describe('canSee', () => {
  const can = (staffShiftIds: number[]) => ({ edit: false, staffShiftIds, attendanceShiftIds: [], aiShiftIds: [] });
  it('members_see_published_and_completed_only', () => {
    expect(['draft', 'published', 'completed', 'cancelled'].filter((status) => canSee(lead, { status, can: can([]) }))).toEqual(['published', 'completed']);
  });
  it('leads_also_see_drafts_they_can_staff_but_never_cancelled', () => {
    expect(canSee(lead, { status: 'draft', can: can([1]) })).toBe(true);
    expect(canSee(lead, { status: 'cancelled', can: can([1]) })).toBe(false);
    expect(canSee(STAFF_POWERS, { status: 'cancelled', can: can([]) })).toBe(true);
  });
});
