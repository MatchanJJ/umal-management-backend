'use client';

import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { EventList } from '@/components/events/EventList';
import { AppGate } from '@/components/layout/AppGate';
import { AppShell } from '@/components/layout/MemberShell';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useEvents, useTags } from '@/lib/api';
import { isStaff } from '../../../shared/enums';
import type { EventDTO } from '../../../shared/events';

function Events({ adviser, canCreate }: { adviser: boolean; canCreate: boolean }) {
  const [status, setStatus] = useState<EventDTO['status'] | 'all'>('all');
  const [tag, setTag] = useState('all');
  // Staff can also filter by tags that are turned off, for older events.
  const tags = useTags(adviser);
  const { data, isLoading } = useEvents(status === 'all' ? undefined : status, tag === 'all' ? undefined : Number(tag));
  return (
    <Tabs value={status} onValueChange={(v) => setStatus(v as typeof status)} className="gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            {adviser && <TabsTrigger value="draft">Draft</TabsTrigger>}
            <TabsTrigger value="published">Published</TabsTrigger>
            <TabsTrigger value="completed">Completed</TabsTrigger>
            {adviser && <TabsTrigger value="cancelled">Cancelled</TabsTrigger>}
          </TabsList>
        <div className="flex flex-wrap items-center gap-2">
          {!!tags.data?.length && (
            <Select value={tag} onValueChange={setTag}>
              <SelectTrigger aria-label="Tag" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tags</SelectItem>
                {tags.data.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {canCreate && (
            <Button asChild>
              <Link href="/events/new/">
                <PlusIcon className="size-4" aria-hidden /> New event
              </Link>
            </Button>
          )}
        </div>
      </div>
      <TabsContent value={status}>
        <EventList events={data?.items} loading={isLoading} empty={tag === 'all' ? undefined : 'No events with this tag.'} />
      </TabsContent>
    </Tabs>
  );
}

export default function EventsPage() {
  return (
    <AppGate require="onboarded">
      {(me) => (
        <AppShell me={me!} title="Events">
          <Events adviser={isStaff(me!.member!.role)} canCreate={me!.access.canCreateEvents} />
        </AppShell>
      )}
    </AppGate>
  );
}
