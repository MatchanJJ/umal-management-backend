'use client';

import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { EventList } from '@/components/events/EventList';
import { AppGate } from '@/components/layout/AppGate';
import { AppShell } from '@/components/layout/MemberShell';
import { Button } from '@/components/ui/button';
import { useEvents } from '@/lib/api';

/** A lead's events: ones they can edit or with a shift their role can staff, drafts included. */
function Manage({ canCreate }: { canCreate: boolean }) {
  const { data, isLoading } = useEvents(undefined, undefined, true);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Events your role can edit or has a shift to staff. Open one to {canCreate ? 'edit it or ' : ''}add or remove people.
        </p>
        {canCreate && (
          <Button asChild>
            <Link href="/events/new/">
              <PlusIcon className="size-4" aria-hidden /> New event
            </Link>
          </Button>
        )}
      </div>
      <EventList events={data?.items} loading={isLoading} empty="No events need you right now." />
    </div>
  );
}

export default function ManagePage() {
  return (
    <AppGate require="onboarded">
      {(me) => (
        <AppShell me={me!} title="Manage">
          <Manage canCreate={me!.access.canCreateEvents} />
        </AppShell>
      )}
    </AppGate>
  );
}
