'use client';

import { useSaveTag, useTags } from '@/lib/api';
import { NamedListSettings } from './NamedListSettings';

/** Settings → Tags: what kind of event it is (Video shoot, Photoshoot, …). */
export function TagsSettings() {
  const { data } = useTags(true);
  return (
    <NamedListSettings
      items={data}
      save={useSaveTag()}
      noun="tag"
      intro="An event can have several tags, and the events list can be filtered by them. Turning a tag off hides it when creating and editing events; events that have it keep it."
      placeholder="Video shoot"
      maxLength={40}
      count={(t) => `${t.eventCount} ${t.eventCount === 1 ? 'event' : 'events'}`}
    />
  );
}
