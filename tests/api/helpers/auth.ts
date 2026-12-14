import { betterAuth } from 'better-auth';
import { testUtils } from 'better-auth/plugins';
import { authOptions } from '../../../server/auth';
import type { Env } from '../../../server/env';
import type { Role } from '../../../shared/enums';

/** Production auth options + Better Auth's test-utils plugin (test-only; never in createAuth). */
export function createTestAuth(env: Env) {
  return betterAuth({ ...authOptions(env), plugins: [testUtils()] });
}

export async function testHelpers(env: Env) {
  return (await createTestAuth(env).$context).test;
}

let seq = 0;

export type SignInOpts = {
  role?: Role;
  access?: 'approved' | 'pending' | 'rejected';
  onboarded?: boolean;
  /** Privacy notice acknowledged (default true, so onboarding tests can post the profile). */
  privacyAck?: boolean;
  status?: 'active' | 'inactive';
  email?: string;
  /** Team names joined on approval, like a real approval does (default: Ambassadors for members). */
  teams?: string[];
};

/**
 * Creates a user in the given access state and returns request headers carrying its session cookie.
 * Goes through the real sign-in hooks (user.create.after → resolveAccess).
 */
export async function signIn(env: Env, opts: SignInOpts = {}) {
  const { role = 'member', access = 'approved', onboarded = true, privacyAck = true, status = 'active' } = opts;
  const email = opts.email ?? `t${++seq}-${role}-${access}@umindanao.edu.ph`;
  const now = new Date().toISOString();
  if (access !== 'pending') {
    await env.DB.prepare(
      `INSERT INTO access_requests (email, status, role, source, created_at, team_ids_json)
       VALUES (?1, ?2, ?3, 'bulk', ?4, (SELECT json_group_array(id) FROM teams WHERE name IN (SELECT value FROM json_each(?5))))`,
    )
      .bind(email, access, role, now, JSON.stringify(opts.teams ?? (role === 'member' ? ['Ambassadors'] : [])))
      .run();
  }
  const test = await testHelpers(env);
  const user = await test.saveUser(test.createUser({ email }));
  if (access === 'approved') {
    await env.DB.prepare(`UPDATE members SET onboarded_at = ?1, privacy_ack_at = ?4, status = ?2 WHERE email = ?3`)
      .bind(onboarded ? now : null, status, email, privacyAck ? now : null)
      .run();
  }
  const { headers } = await test.login({ userId: user.id });
  const member = await env.DB.prepare('SELECT id FROM members WHERE email = ?1').bind(email).first<{ id: number }>();
  return { headers, email, userId: user.id, memberId: member?.id };
}
