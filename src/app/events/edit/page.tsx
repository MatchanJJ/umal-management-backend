'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { EventForm } from '@/components/events/EventForm';
import { AppGate } from '@/components/layout/AppGate';
import { AppShell } from '@/components/layout/MemberShell';
import { Skeleton } from '@/components/ui/skeleton';
import { useEvent } from '@/lib/api';
import type { Access } from '../../../../shared/lead-roles';

function Edit({ access }: { access: Access }) {
  const id = Number(useSearchParams().get('id')) || null;
  const { data, isLoading, isError } = useEvent(id);
  if (isError) return <p className="text-sm text-destructive">Event not found.</p>;
  if (isLoading || !data) return <Skeleton className="h-96 max-w-3xl" />;
  if (!data.can.edit) return <p className="text-sm text-muted-foreground">Your role can&apos;t edit this event.</p>;
  // Keyed by version so a refetch after someone else's edit reloads the form.
  return <EventForm key={`${data.id}-${data.version}`} event={data} leadTagIds={access.staff ? undefined : access.eventTagIds} />;
}

export default function EditEventPage() {
  return (
    <AppGate require="event_editor">
      {(me) => (
        <AppShell me={me!} title="Edit event">
          <Suspense fallback={<Skeleton className="h-96 max-w-3xl" />}>
            <Edit access={me!.access} />
          </Suspense>
        </AppShell>
      )}
    </AppGate>
  );
}
