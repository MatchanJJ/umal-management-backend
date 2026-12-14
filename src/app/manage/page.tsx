'use client';

import { EventList } from '@/components/events/EventList';
import { AppGate } from '@/components/layout/AppGate';
import { AppShell } from '@/components/layout/MemberShell';
import { useEvents } from '@/lib/api';

/** A lead's events: ones with a shift their role can staff, drafts included. */
function Manage() {
  const { data, isLoading } = useEvents(undefined, undefined, true);
  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-sm text-muted-foreground">Events with a shift your role can staff. Open one to add or remove people.</p>
      <EventList events={data?.items} loading={isLoading} empty="No events need you right now." />
    </div>
  );
}

export default function ManagePage() {
  return (
    <AppGate require="onboarded">
      {(me) => (
        <AppShell me={me!} title="Manage">
          <Manage />
        </AppShell>
      )}
    </AppGate>
  );
}
