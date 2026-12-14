'use client';

import { useLeadRoles, useSetMemberLeadRoles, useSetMemberTeams, useTeams } from '@/lib/api';
import type { TeamRef } from '../../../shared/api';
import type { LeadRoleRef } from '../../../shared/lead-roles';
import { MemberChecklist } from './MemberChecklist';

/** Member profile → Teams: they're only offered for their teams' shifts. */
export function MemberTeams({ memberId, current, readOnly }: { memberId: number; current: TeamRef[]; readOnly: boolean }) {
  const { data } = useTeams();
  return (
    <MemberChecklist
      title="Teams"
      current={current}
      active={data}
      save={useSetMemberTeams(memberId)}
      readOnly={readOnly}
      empty="No teams yet. Add them in Settings → Teams."
      unpicked="Not in any team, so they won't be offered for shifts."
    />
  );
}

/** Member profile → Lead roles (e.g. Production Lead), defined in Settings → Roles. */
export function MemberLeadRoles({ memberId, current, readOnly }: { memberId: number; current: LeadRoleRef[]; readOnly: boolean }) {
  const { data } = useLeadRoles();
  return (
    <MemberChecklist
      title="Lead roles"
      current={current}
      active={data?.filter((r) => r.active)}
      save={useSetMemberLeadRoles(memberId)}
      readOnly={readOnly}
      empty="No lead roles yet. Add them in Settings → Roles."
    />
  );
}
