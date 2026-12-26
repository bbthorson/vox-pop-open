---
status: active
last_validated: 2026-12-26
---

# Moderation: reports and takedowns

How something public on Vox Pop gets reported, who looks at it, and what they
can do about it. The atproto product guidelines ask every app to "plan for
moderation reports before you launch"; this is that plan.

## What can be reported

**Public prompts.** They are the only thing Vox Pop shows to just anyone: the prompt page, embeds, link previews and the creator's public
profile.

**Private prompts, by the person they were sent to.** Once signed in, the
recipient can report one or block its sender. It joins the same queue, which
names the account that sent it, since operators can't play or hide a private
prompt: the account is what they act on. If the sender takes the prompt back
first, their uid is in the `[private-prompts] report received` log line. See
[`decisions/private-prompts.md`](decisions/private-prompts.md).

Replies are not reportable. A reply is private to the prompt's owner (and, on an
org prompt, the org's members) and is never published, so its only audience is
the person it was sent to. That person has screening (the allowlist and
blocklist) for unwanted senders. If a creator writes in about abusive replies,
the operator console's Users and Ops screens are where to look.

Profiles are not reportable yet. A public profile's avatar, bio and links are the
next thing to add: see [Not built yet](#not-built-yet).

## How a report arrives

A **Report** button sits beside Share on every public prompt page
(`apps/public/src/components/public/ReportPromptDialog.tsx`). It asks for one
reason and optional details, and sends `POST /api/v1/reports`
(`apps/vox-pop-api/src/adapters/inbound/rest/reports.ts`).

- **Anonymous.** No session, reporter id, IP or contact is stored, and the
  browser sends the request without credentials. The dialog tells the reporter
  that the creator is not told who reported, which is true because Vox Pop does
  not know either.
- **Reasons** follow atproto's `com.atproto.moderation.defs` tokens, so a report
  can later be forwarded to an atproto labeler without a lossy mapping:

  | Id | Shown as | atproto token |
  | :--- | :--- | :--- |
  | `spam` | Spam | `reasonSpam` |
  | `rude` | Harassment or hate | `reasonRude` |
  | `sexual` | Unwanted sexual content | `reasonSexual` |
  | `violation` | Illegal, or breaks the rules | `reasonViolation` |
  | `misleading` | Misleading or impersonation | `reasonMisleading` |
  | `other` | Something else | `reasonOther` |

- **Bounded.** 20 reports an hour per client, only real prompts (read from
  Antiphony before anything is written), and at most 50 open reports per prompt
  (`MAX_OPEN_REPORTS_PER_SUBJECT` in
  `apps/vox-pop-api/src/adapters/outbound/postgres/content-reports.ts`); past
  that, reports are accepted and dropped.

Reports are stored in `content_reports` (migration
`apps/vox-pop-api/migrations/0028_content_reports.sql`) and never deleted when
handled, only resolved.

## Who handles them, and how

Operators are the DIDs on the BFF's `ADMIN_DIDS` allowlist. The work happens in
the operator console:

1. **Overview** shows the open report count, in red when it isn't zero.
2. **Reports** (`/admin/reports`) lists every reported prompt, the one waiting
   longest first, with its reasons, counts and the newest details.
3. Open the prompt (its id links to the Content screen) and listen before
   deciding.
4. Back on Reports, give a reason and either:
   - **Hide prompt**: the takedown described in
     [`specs/admin-dashboard.md`](../specs/admin-dashboard.md) § 8. It 404s for
     everyone but its creator, leaves the creator's profile, stops taking
     replies, and closes every open report on it. Reversible from the Content
     screen.
   - **Dismiss**: closes the reports and leaves the prompt up.

Both are written to the audit log (`report.hide`, `report.dismiss`) with the
operator's DID and reason, before the action runs.

### What gets hidden

The rule is the Terms' Acceptable Use section: nothing illegal, harmful or
abusive. In practice, hide a prompt that is spam, harasses or threatens a
person, carries sexual content the listener didn't choose to hear, impersonates
someone, or is illegal. Dismiss one that is merely disagreeable, critical, or
satirical. When unsure, hide: it is reversible, and the creator can write in.

### How fast

**Every report is acted on within a week** (`REPORT_RESPONSE_DAYS` in
`apps/vox-pop-api/src/lib/report-alerts.ts`). That is the starting commitment,
set 2026-12-20, and it is meant to get shorter: change the constant and this
line together, since the daily reminder counts down to it. Child sexual abuse
material is the exception, below: act on it the day it is seen.

### Alerts

Operators are pushed to, on every device they have registered for
notifications (`apps/vox-pop-api/src/lib/report-alerts.ts`):

- **A new report**, when a prompt gets its first open report. Later reports on
  the same prompt join the pile and send nothing. At most 10 of these an hour
  across all prompts, because reporting is public and anonymous; past that,
  reports are still stored and the reminder counts them.
- **A daily reminder**, at 16:07 UTC (8:07 Pacific standard time) while
  anything is open: how many reports, how old the oldest is, and how many days
  are left of the week.

The push says the reason and links to `/admin/reports`. It never quotes the
prompt, because it lands on a lock screen. An operator gets alerts only after
signing in to Vox Pop with the DID on `ADMIN_DIDS` and turning on notifications
on the web app or the phone app. An alert that reaches nobody is logged at warn
by the BFF.

### Child sexual abuse material

**Vox Pop deletes it, but not on the day it is found.** US law makes deleting it
straight away the wrong move. A provider that learns of apparent child sexual
abuse material must report it to NCMEC's CyberTipline as soon as reasonably
possible, and must preserve it for a year after the report (18 U.S.C. § 2258A,
as amended by the REPORT Act in 2024). The duty covers images and video, which
here means avatars and the audiogram video. Since 2024 it also covers child sex
trafficking and the enticement of a child, which a voice recording can be
evidence of. Audio alone is less clear-cut; report it anyway.

So the order is:

1. **Hide it at once.** Use **Hide prompt**, reason "CSAM; reported to NCMEC".
   It leaves every public surface. The creator can still see it in their inbox.
2. **Don't copy, download, forward or replay it** beyond what the report needs.
   Don't send it to anyone but NCMEC or law enforcement, and that includes
   other operators.
3. **Report it to the CyberTipline** the same day. Filing as a provider needs
   an account with NCMEC set up in advance: register before launch, not during
   the first incident.
4. **Preserve it for a year.** Hiding keeps the Antiphony record and the
   `content_reports` rows, which is the preservation. Note the CyberTipline
   report number in the audit reason. If the creator also uploaded it as a
   profile avatar, remove that from the public profile and keep the file.
5. **Delete it after the year**, unless law enforcement asked for it to be kept
   longer. There is no button for this yet (see below). Until there is, it is a
   manual deletion from Antiphony and R2, recorded in the audit log.

Get legal advice to confirm this before launch. It is a summary of the statute,
not a legal opinion.

### When a creator disagrees

A creator whose prompt was hidden still sees it in their inbox. There is no
in-app appeal; they write to the support address in the Terms, and an operator
restores it from the Content screen if the takedown was wrong (audited as
`content.unhide`).

## Not built yet

- **Reporting a profile** (avatar, bio, links) and, once Bluesky replies show on
  prompt pages, reporting those through Bluesky's own moderation.
- **Telling the creator** why their prompt was hidden.
- **Hard deletion from the console**, for the end of a CSAM preservation period
  and for erasure requests on a single prompt.
- **Forwarding to an atproto labeler** once prompts are posted to the network,
  which is what the atproto-aligned reasons are for.
- **Email alerts**, for operators who don't keep a device registered for
  notifications. Vox Pop has no email sender today.
