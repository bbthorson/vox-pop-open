// Vox Pop x Atmosphere Groups design spike (specs/organizations.md, phase 6;
// findings in docs/atmosphere-groups-spike-2026-12.md).
//
// Runs a local world (the reference PDS + PLC from group-host's harness, and
// group-host itself) and checks, as Vox Pop would do it:
//   1. Vox Pop signs in as an org's group: a shared session one admin approves.
//   2. With it, creates a per-prompt reply space (org.atgrp.policy: the admin
//      role may write replies as the group, nobody reads; unlisted) and writes
//      a reply into it as the group.
//   3. Who can read that space: Vox Pop's session, the approving admin, a
//      plain member, and whether an admin can open it up to themselves.
//   4. What happens to Vox Pop's session when its approving admin is demoted,
//      then removed, and when another admin re-approves.
//   5. deleteSpace on a space with replies, and recreating the same skey.
//   6. provisionGroup: Vox Pop starting a group for someone.
//   7. A replies-reader role in each reply space's policy, held by nobody
//      until an admin assigns it (open question 13).
//
// Not part of any build or test. To run it (Node 24, Rust stable; the build
// needs knotless.dev, where group-host's atproto crate is published):
//
//   git clone https://github.com/bluesky-social/group-host   # 0.9.0 was used
//   (cd group-host && cargo build -p group-host -p atgrp)
//   (cd group-host/harness && npm ci)
//   node scripts/spikes/atmosphere-groups.mjs ./group-host
//
// It prints PASS / FAIL / INFO per step and writes results.json to the cwd.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const GH = process.argv[2];
const { line, free, serviceAuth } = await import(join(GH, 'harness/world.mjs'));
const { OAuthClient } = await import(join(GH, 'harness/oauth-app.mjs'));

const results = [];
const note = (step, ok, detail) => {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : ok === false ? 'FAIL' : 'INFO'}  ${step}\n      ${JSON.stringify(detail)}`);
};

// ---------------------------------------------------------------- the world
const children = [];
const stop = () => children.reverse().forEach((c) => c.kill('SIGTERM'));
process.on('exit', stop);

const pds = spawn('node', [join(GH, 'harness/pds.mjs'), '--accounts', 'alice,bob,carol'], {
  stdio: ['pipe', 'pipe', 'inherit']
});
children.push(pds);
const net = JSON.parse(await line(pds, (l) => l.startsWith('{"pds"')));
const acct = Object.fromEntries(net.accounts.map((a) => [a.handle.split('.')[0], a]));

const hostPort = await free();
const host = `http://localhost:${hostPort}`;
const hostDid = `did:web:localhost%3A${hostPort}`;

// Vox Pop's client metadata, one path per scope it asks for.
const APPS = {
  voxpop: {
    scope: [
      'atproto',
      'space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post' +
        '&action=read&action=create&action=delete&manage=create&manage=update&manage=delete'
    ].join(' ')
  }
};
const apps = http.createServer((req, res) => {
  const [, name] = new URL(req.url, 'http://x').pathname.split('/');
  const app = APPS[name];
  if (!app) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      client_id: `${appsOrigin}/${name}/client-metadata.json`,
      client_name: 'Vox Pop (spike)',
      redirect_uris: [`${appsOrigin}/${name}/callback`],
      scope: app.scope,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
      dpop_bound_access_tokens: true
    })
  );
});
await new Promise((r) => apps.listen(0, '127.0.0.1', r));
const appsOrigin = `http://localhost:${apps.address().port}`;
children.push({ kill: () => apps.close() });

const server = spawn(join(GH, 'target/debug/group-host'), [], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    ...process.env,
    PORT: String(hostPort),
    PUBLIC_URL: host,
    CONSOLE_URL: 'http://127.0.0.1:9',
    DATA_DIR: mkdtempSync(join(tmpdir(), 'voxpop-spike-')),
    PLC_URL: net.plc,
    DID_WEB_SCHEME: 'http',
    HANDLE_DOMAIN: '.groups.test',
    HANDLE_RESOLVERS: net.pds,
    DNS_SERVERS: '127.0.0.1:1',
    RATE_LIMITS: 'off',
    PROVISIONING_CLIENTS: '*',
    RUST_LOG: 'warn'
  }
});
children.push(server);
await line(server, (l) => l.startsWith('listening on'));
note('world', null, { host, pds: net.pds, spacesOnPds: net.spaces });

// ---------------------------------------------------------------- helpers
/** A member's own call to the host, with service auth from their PDS. */
const asMember = async (who, nsid, { query, body } = {}) => {
  const token = await serviceAuth(net.pds, acct[who], hostDid, nsid);
  const url = new URL(`${host}/xrpc/${nsid}`);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/** The atgrp command, as a member. */
const atgrp = (who, ...args) => {
  try {
    const out = execFileSync(join(GH, 'target/debug/atgrp'), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ATGRP_HOST: host,
        ATGRP_HOST_DID: hostDid,
        PDS_URL: net.pds,
        ATGRP_AS: acct[who].handle,
        ATGRP_PASSWORD: acct[who].password
      }
    });
    return { ok: true, out: out.trim() };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() };
  }
};

/** Vox Pop signs in as `group`, approved by `approver`: its client and tokens. */
const signIn = async (group, approver, app = 'voxpop') => {
  const id = `${appsOrigin}/${app}/client-metadata.json`;
  const client = new OAuthClient(host, id, `${appsOrigin}/${app}/callback`);
  const authorize = new URL(await client.push(group));
  const requestUri = authorize.searchParams.get('request_uri');
  const shown = await asMember(approver, 'org.atgrp.internal.getAuthorization', {
    query: { requestUri }
  });
  const approved = await asMember(approver, 'org.atgrp.internal.approveAuthorization', {
    body: { requestUri, group }
  });
  if (approved.status !== 200) return { client, shown, approved };
  const tokens = await client.exchange(approved.body.redirectUrl);
  return { client, shown, approved, tokens };
};

const call = (s, nsid, input) =>
  s?.tokens
    ? s.client.call(nsid, s.tokens.access_token, nsid.includes('Record') ? { repo: group, ...input } : input)
    : Promise.resolve({ status: 0, body: 'no session' });
const get = (s, nsid, query) => {
  if (!s?.tokens) return Promise.resolve({ status: 0, body: 'no session' });
  const url = new URL(`${host}/xrpc/${nsid}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return s.client.send(url.href, { method: 'GET' }, s.tokens.access_token);
};

const tid = () => {
  // A TID-shaped rkey, as Antiphony mints prompt rkeys.
  const s = '234567abcdefghijklmnopqrstuvwxyz';
  let n = BigInt(Date.now()) * 1000n;
  let out = '';
  for (let i = 0; i < 11; i++) {
    out = s[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out + '22';
};

const reply = (text) => ({
  $type: 'dev.antiphony.audio.post',
  text,
  createdAt: new Date().toISOString()
});

// ---------------------------------------------------------------- 0. the org
const made = await asMember('alice', 'org.atgrp.internal.createGroup', {
  body: { handle: 'acme.groups.test', displayName: 'Acme' }
});
const group = made.body?.did;
note('0. alice creates the Acme group', made.status === 200, { status: made.status, group });

// ---------------------------------------------------------------- 1. sign in
const s1 = await signIn(group, 'alice');
const offered = s1.shown.body?.groups?.find((g) => g.did === group) ?? s1.shown.body?.groups?.[0];
note('1a. what alice is shown before approving (granted / withheld)', null, {
  status: s1.shown.status,
  granted: offered?.granted,
  withheld: offered?.withheld
});
note('1b. Vox Pop gets a group session approved by alice', !!s1.tokens, {
  approve: s1.approved.status,
  sub: s1.tokens?.sub,
  member: s1.tokens?.member,
  scope: s1.tokens?.scope,
  expires_in: s1.tokens?.expires_in,
  refresh: !!s1.tokens?.refresh_token
});
if (!s1.tokens) process.exit(1);

// ---------------------------------------------------------------- 2. space + reply
const skey = tid();
const space = `at:space/${group}/audio.voxpop.space.replies/${skey}`;
const WRITE = 'space:audio.voxpop.space.replies?collection=dev.antiphony.audio.post&action=create&action=update&action=delete';
// The admin role may act as the group in the space (write replies), and reads nothing.
const policy = {
  $type: 'org.atgrp.policy',
  grants: [{ role: 'admin', read: false, write: false, permissions: [WRITE] }],
  unlisted: true,
  publicRead: false
};
const created = await call(s1, 'com.atproto.space.createSpace', {
  spaceType: 'audio.voxpop.space.replies',
  skey,
  policy
});
note('2a. createSpace, no grants, unlisted', created.status === 200, { status: created.status, body: created.body });

let s = s1;
let wrote = await call(s, 'com.atproto.space.createRecord', {
  space,
  collection: 'dev.antiphony.audio.post',
  record: reply('first reply')
});
note('2b. createRecord as the group with the first session', wrote.status === 200, {
  status: wrote.status,
  body: wrote.body
});
if (wrote.status !== 200) {
  // The write scope may have been withheld because no space of the type
  // existed at approval. Approve again now that one does.
  const s1b = await signIn(group, 'alice');
  note('2c. a second approval once a reply space exists', !!s1b.tokens, { scope: s1b.tokens?.scope });
  s = s1b;
  wrote = await call(s, 'com.atproto.space.createRecord', {
    space,
    collection: 'dev.antiphony.audio.post',
    record: reply('first reply')
  });
  note('2d. createRecord with the second session', wrote.status === 200, { status: wrote.status, body: wrote.body });
}

// A second prompt's space, made with the session approved before it existed.
const skey2 = tid().replace(/22$/, '23');
const space2 = `at:space/${group}/audio.voxpop.space.replies/${skey2}`;
const c2 = await call(s, 'com.atproto.space.createSpace', { spaceType: 'audio.voxpop.space.replies', skey: skey2, policy });
const w2 = await call(s, 'com.atproto.space.createRecord', {
  space: space2,
  collection: 'dev.antiphony.audio.post',
  record: reply('reply to a later prompt')
});
note('2e. a later prompt: new space + reply with the same session', c2.status === 200 && w2.status === 200, {
  createSpace: c2.status,
  createRecord: w2.status,
  body: w2.status === 200 ? undefined : w2.body
});

const spacesShown = (await asMember('alice', 'org.atgrp.internal.getGroup', { query: { group } })).body?.spaces;
note('2f. is the unlisted reply space in the group index alice sees?', null, {
  spaces: spacesShown?.map((x) => x.uri ?? x)
});

// ---------------------------------------------------------------- 3. who reads
const readAs = async (who) =>
  asMember(who, 'org.atgrp.internal.listSpaceRecords', { query: { group, space } });

const aliceRead = await readAs('alice');
note('3a. alice (admin) lists the reply space', null, { status: aliceRead.status, body: aliceRead.body?.error ?? aliceRead.body?.records?.length });

const dt = await get(s, 'com.atproto.space.getDelegationToken', { space });
note('3b. Vox Pop session buys a delegation token (needed to read/sync, or to delegate to Antiphony)', null, {
  status: dt.status,
  body: dt.status === 200 ? 'token' : dt.body
});

// carol joins as a plain member.
const askToJoin = (who) => asMember(who, 'org.atgrp.requestJoin', { body: { group, message: 'hi' } });
const carolAsk = await askToJoin('carol');
const carolIn = atgrp('alice', 'member', 'assign', group, acct.carol.did, 'member');
note('3c0. carol asks to join and is admitted', carolIn.ok, { ask: carolAsk.status, assign: carolIn.ok ? 'ok' : carolIn.out });
const carolRead = await readAs('carol');
note('3c. carol (member) lists the reply space', null, {
  assign: carolIn.ok ? 'ok' : carolIn.out,
  status: carolRead.status,
  body: carolRead.body?.error ?? carolRead.body?.records?.length
});

// Can an admin open the space to themselves?
const open = await call(s, 'com.atproto.space.updateSpace', {
  space,
  policy: { ...policy, grants: [{ role: 'admin', read: true, permissions: [WRITE] }] }
});
note('3d. Vox Pop session (alice) grants admin read on the space', null, { status: open.status, body: open.body });
const aliceRead2 = await readAs('alice');
note('3e. alice lists the reply space after that attempt', null, {
  status: aliceRead2.status,
  body: aliceRead2.body?.error ?? aliceRead2.body?.records?.length
});
// Same thing through alice's own console-style token for that space.
const ga = await asMember('alice', 'org.atgrp.internal.getGroupAuth', { body: { group, space: space2 } });
note('3f. alice asks getGroupAuth for the second reply space', null, { status: ga.status, body: ga.body?.scope ?? ga.body });
// A brand-new admin role with read on all spaces, assigned to herself.
const role = atgrp('alice', 'role', 'set', group, 'listener', '--permissions', 'space:audio.voxpop.space.replies?action=read');
note('3g. alice makes a role with read permission on reply spaces', null, { ok: role.ok });
const self = atgrp('alice', 'member', 'assign', group, acct.alice.did, 'admin,member,listener');
const sl = await signIn(group, 'alice');
const dt2 = await get(sl, 'com.atproto.space.getDelegationToken', { space: space2 });
const lr = await readAs('alice');
note('3h. alice gives herself that role; can she (or a new app session) read now?', null, {
  assign: self.ok ? 'ok' : self.out,
  delegationToken: dt2.status === 200 ? 'token' : dt2.body,
  listSpaceRecords: lr.status
});

// ---------------------------------------------------------------- 4. the approving admin
await askToJoin('bob');
const bobIn = atgrp('alice', 'member', 'assign', group, acct.bob.did, 'admin,member');
note('4a. bob made an admin', bobIn.ok, bobIn.out);

const demote = atgrp('bob', 'member', 'assign', group, acct.alice.did, 'member');
const afterDemote = await call(s, 'com.atproto.space.createRecord', {
  space: space2,
  collection: 'dev.antiphony.audio.post',
  record: reply('after alice was demoted')
});
note('4b. bob demotes alice; Vox Pop writes with her session', null, {
  demote: demote.ok ? 'ok' : demote.out,
  status: afterDemote.status,
  body: afterDemote.body
});
const refreshed = await s.client.form('/oauth/token', {
  grant_type: 'refresh_token',
  refresh_token: s.tokens.refresh_token
});
note('4c. refresh after demotion', null, { status: refreshed.status, scope: refreshed.body?.scope, error: refreshed.body?.error });
if (refreshed.status === 200) s.tokens = refreshed.body;

const eject = atgrp('bob', 'member', 'eject', group, acct.alice.did);
const afterEject = await call(s, 'com.atproto.space.createRecord', {
  space: space2,
  collection: 'dev.antiphony.audio.post',
  record: reply('after alice left')
});
note('4d. bob ejects alice; Vox Pop writes with her session', null, {
  eject: eject.ok ? 'ok' : eject.out,
  status: afterEject.status,
  body: afterEject.body
});

// Bob re-authorizes Vox Pop, as the org's remaining admin would.
const sb = await signIn(group, 'bob');
const afterReauth = sb.tokens
  ? await call(sb, 'com.atproto.space.createRecord', {
      space: space2,
      collection: 'dev.antiphony.audio.post',
      record: reply('after bob re-approved')
    })
  : { status: 0 };
note('4e. bob re-approves Vox Pop; it writes again', afterReauth.status === 200, {
  scope: sb.tokens?.scope,
  status: afterReauth.status,
  body: afterReauth.status === 200 ? undefined : afterReauth.body
});

// ---------------------------------------------------------------- 5. delete
// A space the admin role also reads, so the delete/recreate is visible.
const skey3 = tid().replace(/22$/, '24');
const space3 = `at:space/${group}/audio.voxpop.space.replies/${skey3}`;
const readable = { ...policy, grants: [{ role: 'admin', read: true, permissions: [WRITE] }] };
const c3 = await call(sb, 'com.atproto.space.createSpace', { spaceType: 'audio.voxpop.space.replies', skey: skey3, policy: readable });
const w3 = await call(sb, 'com.atproto.space.createRecord', { space: space3, collection: 'dev.antiphony.audio.post', record: reply('kept reply') });
const before = await asMember('bob', 'org.atgrp.internal.listSpaceRecords', { query: { group, space: space3 } });
note('5-. a space bob (admin) may read: create, write, list', null, { create: c3.status, write: w3.status, list: before.body?.records?.map((r) => r.value?.text) ?? before.body });
const del = await call(sb, 'com.atproto.space.deleteSpace', { space: space3 });
note('5a. deleteSpace on a space holding a reply', null, { status: del.status, body: del.body });
const again = await call(sb, 'com.atproto.space.createSpace', { spaceType: 'audio.voxpop.space.replies', skey: skey3, policy: readable });
note('5b. recreate the same skey', null, { status: again.status, body: again.body });
const bobRead = await asMember('bob', 'org.atgrp.internal.listSpaceRecords', { query: { group, space: space3 } });
note('5c. bob lists the recreated space (old reply back?)', null, {
  status: bobRead.status,
  body: bobRead.body?.error ?? bobRead.body?.records?.map((r) => r.value?.text)
});

// ---------------------------------------------------------------- 7. reader role
// open question 13: every reply space names a `replies-reader` role with read,
// which nobody holds until an admin assigns it, to themselves or anyone.
{
  const withReader = {
    ...policy,
    grants: [...policy.grants, { role: 'replies-reader', read: true, write: false }]
  };
  const sk = tid().replace(/22$/, '25');
  const sp = `at:space/${group}/audio.voxpop.space.replies/${sk}`;
  // Before the role exists.
  const early = await call(sb, 'com.atproto.space.createSpace', { spaceType: 'audio.voxpop.space.replies', skey: sk, policy: withReader });
  note('7a. createSpace naming replies-reader before the role exists', null, { status: early.status, body: early.body });
  const made = atgrp('bob', 'role', 'set', group, 'replies-reader', '--display-name', 'Replies reader');
  let created = early;
  if (early.status !== 200)
    created = await call(sb, 'com.atproto.space.createSpace', { spaceType: 'audio.voxpop.space.replies', skey: sk, policy: withReader });
  const w = await call(sb, 'com.atproto.space.createRecord', { space: sp, collection: 'dev.antiphony.audio.post', record: reply('a private reply') });
  note('7b. role made; space created; reply written', created.status === 200 && w.status === 200, {
    role: made.ok ? 'ok' : made.out, createSpace: created.status, write: w.status
  });
  const before = await asMember('bob', 'org.atgrp.internal.listSpaceRecords', { query: { group, space: sp } });
  const self = atgrp('bob', 'member', 'assign', group, acct.bob.did, 'admin,member,replies-reader');
  const after = await asMember('bob', 'org.atgrp.internal.listSpaceRecords', { query: { group, space: sp } });
  const roster = atgrp('carol', 'member', 'list', group);
  note('7c. bob (admin) reads before / after assigning himself replies-reader', after.status === 200 && before.status !== 200, {
    before: before.status,
    assign: self.ok ? 'ok' : self.out,
    after: after.status,
    texts: after.body?.records?.map((r) => r.value?.text).filter(Boolean),
    carolSeesRole: roster.ok ? roster.out.includes('replies-reader') : roster.out
  });
  const carolTry = atgrp('carol', 'member', 'assign', group, acct.carol.did, 'member,replies-reader');
  note('7d. carol (plain member) tries to assign herself replies-reader', !carolTry.ok, { out: carolTry.ok ? 'ok' : carolTry.out.slice(0, 200) });
}

// ---------------------------------------------------------------- 6. provisionGroup
{
  const id = `${appsOrigin}/voxpop/client-metadata.json`;
  const c = new OAuthClient(host, id, `${appsOrigin}/voxpop/callback`);
  const nsid = 'org.atgrp.internal.provisionGroup';
  const token = await serviceAuth(net.pds, acct.carol, hostDid, nsid);
  const p = await c.send(
    `${host}/xrpc/${nsid}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        handle: 'globex.groups.test',
        displayName: 'Globex',
        clientId: id,
        scope: APPS.voxpop.scope
      })
    }
  );
  note('6. provisionGroup: Vox Pop starts a group for carol and is signed in to it', p.status === 200, {
    status: p.status,
    did: p.body?.did,
    scope: p.body?.session?.scope,
    error: p.body?.error,
    message: p.body?.message
  });
}

writeFileSync(join(process.cwd(), 'results.json'), JSON.stringify(results, null, 2));
stop();
process.exit(0);
