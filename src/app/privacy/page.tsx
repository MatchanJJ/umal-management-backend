'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { AppGate } from '@/components/layout/AppGate';
import { Button } from '@/components/ui/button';
import { usePrivacyAck } from '@/lib/api';
import { signOut } from '@/lib/auth-client';

// Draft notice under the Data Privacy Act of 2012 (RA 10173). Needs adviser / UM DPO sign-off before the wider invite.
const SECTIONS: { title: string; body: string }[] = [
  {
    title: 'Who we are',
    body: 'UMAL Management is run by the University of Mindanao Ambassadors League (UMAL), UM Matina Campus, Davao City, to staff university events with ambassadors.',
  },
  {
    title: 'What we collect',
    body: 'Your name, UM email and the student number in it, college, course, year level, batch year, gender, height, T-shirt size, your class schedule and unavailability for each term, and the shifts you are assigned to and your attendance.',
  },
  {
    title: 'Why',
    body: 'To assign volunteers who are free, match what an event needs (for example gender or height for ushering), spread the work fairly, and keep a record of who served.',
  },
  {
    title: 'Who sees it',
    body: 'UMAL advisers, and members an adviser makes a lead (for example a Production Lead), who see the names and emails of people on the shifts they staff and whether they are free. Other members do not see your profile or schedule. Emails about your shifts are sent through Resend, an email service, which receives your name, email and the shift details. The AssignAI assistant never receives your name, email, student number or other personal details; it only sees the adviser’s request and event times.',
  },
  {
    title: 'How long we keep it',
    body: 'While you are a UMAL member, and for one school year after you leave so service records can be confirmed.',
  },
  {
    title: 'Your rights',
    body: 'You can ask to see, correct or delete your data, or withdraw from UMAL Management, by contacting a UMAL adviser. You can also raise concerns with UM’s Data Protection Officer.',
  },
];

function PrivacyNotice() {
  const [agreed, setAgreed] = useState(false);
  const ack = usePrivacyAck();
  return (
    <main className="min-h-svh bg-background">
      {/* Brand band (Design Brief §5), same as onboarding: this is the first step of it. */}
      <header className="bg-primary px-4 py-8 text-primary-foreground sm:px-6">
        <div className="mx-auto max-w-2xl">
          <p className="text-sm font-medium text-primary-foreground/85">Welcome to UMAL</p>
          <h1 className="mt-1 text-2xl font-bold sm:text-3xl">How we use your information</h1>
          <span aria-hidden className="mt-3 block h-[3px] w-10 bg-secondary" />
        </div>
      </header>

      <div className="mx-auto max-w-2xl space-y-6 px-4 py-8 sm:px-6">
        <dl className="space-y-4 text-sm">
          {SECTIONS.map(({ title, body }) => (
            <div key={title}>
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1 text-muted-foreground">{body}</dd>
            </div>
          ))}
        </dl>

        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            // The gate moves on by itself once /api/me shows the acknowledgement.
            ack.mutate(undefined, { onError: (err) => toast.error(err.message) });
          }}
        >
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-4 text-sm">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span>I have read this notice and agree to UMAL processing my information for these purposes.</span>
          </label>
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => signOut()}>
              Sign out
            </Button>
            <Button type="submit" disabled={!agreed || ack.isPending}>
              {ack.isPending ? 'Saving…' : 'Continue'}
            </Button>
          </div>
        </form>
      </div>
    </main>
  );
}

export default function PrivacyPage() {
  return <AppGate require="privacy">{() => <PrivacyNotice />}</AppGate>;
}
