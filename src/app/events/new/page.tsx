'use client';

import { EventForm } from '@/components/events/EventForm';
import { AppGate } from '@/components/layout/AppGate';
import { AppShell } from '@/components/layout/MemberShell';

export default function NewEventPage() {
  return (
    <AppGate require="event_editor">
      {(me) => (
        <AppShell me={me!} title="New event">
          <EventForm leadTagIds={me!.access.staff ? undefined : me!.access.eventTagIds} />
        </AppShell>
      )}
    </AppGate>
  );
}
