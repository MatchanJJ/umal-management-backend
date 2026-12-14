'use client';

import { useSaveTeam, useTeams } from '@/lib/api';
import { NamedListSettings } from './NamedListSettings';

/** Settings → Teams: the groups members belong to (Ambassadors, Production, …). */
export function TeamsSettings() {
  const { data } = useTeams(true);
  return (
    <NamedListSettings
      items={data}
      save={useSaveTeam()}
      noun="team"
      intro="Members can be in more than one team. Turning a team off hides it when approving access and editing members; the people in it keep it on their profile."
      placeholder="Production"
      maxLength={60}
      count={(t) => `${t.memberCount} active ${t.memberCount === 1 ? 'member' : 'members'}`}
    />
  );
}
