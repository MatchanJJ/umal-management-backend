import { describe, expect, it } from 'vitest';
import { icsFor, mailFor } from '../../server/services/email';

const row = { id: 7, email: 'ana@umindanao.edu.ph', firstName: 'Ana', title: 'Expo, Day 1; main', venue: 'Gym', label: 'Desk', startAt: '2027-03-04T08:00', endAt: '2027-03-04T12:00', reason: null };

describe('assignment email', () => {
  it('calendar_file_is_in_utc_and_escapes_text', () => {
    const ics = icsFor(row, 'assigned', new Date('2026-12-16T01:02:03.456Z'));
    expect(ics).toContain('DTSTART:20270304T000000Z\r\n'); // 08:00 Manila
    expect(ics).toContain('DTEND:20270304T040000Z\r\n');
    expect(ics).toContain('DTSTAMP:20261216T010203Z\r\n');
    expect(ics).toContain('SUMMARY:Expo\\, Day 1\\; main: Desk\r\n');
    expect(ics).toContain('UID:assignment-7@umal');
    expect(ics).toContain('METHOD:PUBLISH');
  });

  it('a_cancellation_cancels_the_same_calendar_entry', () => {
    const ics = icsFor(row, 'cancelled');
    expect(ics).toContain('UID:assignment-7@umal');
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('SEQUENCE:1');
  });

  it('says_when_where_and_why', () => {
    expect(mailFor(row, 'assigned', 'https://app')).toMatchObject({
      to: 'ana@umindanao.edu.ph',
      subject: "You're on Expo, Day 1; main: Desk",
      text: expect.stringContaining('When: 2027-03-04 08:00 to 12:00 (Manila time)\nWhere: Gym'),
    });
    expect(mailFor({ ...row, reason: 'Rain' }, 'cancelled', 'https://app').text).toContain('Reason: Rain');
  });
});
