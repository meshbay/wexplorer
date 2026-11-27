'use strict';
/**
 * GVfs integration: parsing `gio mount -li`, and the credential dialogue with
 * `gio mount`, replayed by a fake gio that prints the same prompts.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mounts = require(path.join(__dirname, '..', '..', 'src', 'main', 'mounts'));

const LISTING = `Drive(0): SanDisk Extreme 55AE
  Type: GProxyDrive (GProxyVolumeMonitorUDisks2)
  ids:
   unix-device: '/dev/sdg'
  is_removable=1
  can_eject=0
  can_stop=1
  Volume(0): SANDISK
    Type: GProxyVolume (GProxyVolumeMonitorUDisks2)
    ids:
     unix-device: '/dev/sdg1'
     label: 'SANDISK'
    can_mount=1
    can_eject=0
    Mount(0): SANDISK -> file:///media/me/SANDISK
      Type: GProxyMount (GProxyVolumeMonitorUDisks2)
      can_unmount=1
      can_eject=0
      is_shadowed=0
  Volume(1): Clé vide
    ids:
     unix-device: '/dev/sdg2'
    can_mount=1
Drive(1): Generic SD/MMC
  ids:
   unix-device: '/dev/sdc'
  is_removable=1
  can_eject=1
  can_stop=0
Volume(0): Phone
  Type: GProxyVolume (GProxyVolumeMonitorMTP)
  can_mount=1
  Mount(0): Phone -> mtp://Phone_123/
    can_unmount=1
Mount(0): photos sur nas -> smb://nas/photos/
  Type: GDaemonMount
  can_unmount=1
  can_eject=0
  is_shadowed=0
`;

test('parses drives, volumes and mounts with their flags', () => {
  const l = mounts.parseList(LISTING);
  assert.strictEqual(l.drives.length, 2);
  const d = l.drives[0];
  assert.strictEqual(d.device, '/dev/sdg');
  assert.strictEqual(d.is_removable, true);
  assert.strictEqual(d.can_stop, true);
  assert.strictEqual(d.volumes.length, 2);
  assert.strictEqual(d.volumes[0].device, '/dev/sdg1');
  assert.strictEqual(d.volumes[0].mount.uri, 'file:///media/me/SANDISK');
  assert.strictEqual(d.volumes[0].mount.can_unmount, true);
  assert.strictEqual(d.volumes[1].name, 'Clé vide');
  assert.strictEqual(d.volumes[1].mount, null);
  assert.strictEqual(l.drives[1].can_eject, true);
  assert.strictEqual(l.volumes[0].mount.uri, 'mtp://Phone_123/');
  assert.deepStrictEqual(l.mounts.map((m) => [m.name, m.uri]), [['photos sur nas', 'smb://nas/photos/']]);
});

// A fake `gio mount` that follows a script: a list of [prompt, expected answer] then an exit code.
function fakeGio(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gio-'));
  const file = path.join(dir, 'gio');
  fs.writeFileSync(file, `#!/usr/bin/env node
const script = ${JSON.stringify(script)};
const rl = require('readline').createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
(async () => {
  for (const step of script) {
    if (step.print) process.stdout.write(step.print);
    if (step.expect !== undefined) {
      const { value } = await lines.next();
      if (value !== step.expect) { process.stderr.write('gio: smb://x/y: Permission denied\\n'); process.exit(2); }
    }
    if (step.exit !== undefined) { if (step.stderr) process.stderr.write(step.stderr); process.exit(step.exit); }
  }
})();
`);
  fs.chmodSync(file, 0o755);
  return file;
}

const SMB_AUTH = [
  { print: 'Authentification requise\nSaisissez le mot de passe pour « photos » sur « nas » :\nUser [me]: ', expect: 'bob' },
  { print: 'Domain [WORKGROUP]: ', expect: 'HOME' },
  { print: 'Password: ', expect: 's3cret' },
  { exit: 0 },
];

test('asks for credentials, then mounts with them', async () => {
  const gio = fakeGio(SMB_AUTH);
  const first = await mounts.askMount('smb://nas/photos', null, { gio });
  assert.strictEqual(first.auth, true);
  assert.deepStrictEqual(first.fields, ['user', 'domain', 'password']);
  assert.deepStrictEqual(first.defaults, { user: 'me' });
  assert.match(first.message, /Saisissez le mot de passe pour « photos »/);
  const ok = await mounts.askMount('smb://nas/photos', { user: 'bob', domain: 'HOME', password: 's3cret' }, { gio });
  assert.deepStrictEqual(ok, { ok: true });
});

test('a refused password is reported, not retried forever', async () => {
  const gio = fakeGio([
    { print: 'Password: ', expect: 'wrong' },
    { print: 'Authentication required\nPassword: ', expect: 'never' },
  ]);
  const r = await mounts.askMount('sftp://bob@host/', { password: 'wrong' }, { gio });
  assert.strictEqual(r.auth, true);
  assert.strictEqual(r.failed, true);
});

test('host-key questions are passed to the user', async () => {
  const gio = fakeGio([
    { print: "Can't verify the identity of \"host\".\n[1] Log In Anyway\n[2] Cancel Login\nChoice: ", expect: '1' },
    { exit: 0 },
  ]);
  const q = await mounts.askMount('sftp://host/', null, { gio });
  assert.deepStrictEqual(q.choices, ['Log In Anyway', 'Cancel Login']);
  assert.match(q.question, /verify the identity/);
  assert.deepStrictEqual(await mounts.askMount('sftp://host/', { choice: 0 }, { gio }), { ok: true });
});

test('errors carry the backend message', async () => {
  const gio = fakeGio([{ exit: 2, stderr: 'gio: smb://nas/x: Impossible de monter le partage Windows : Connexion refusée\n' }]);
  assert.deepStrictEqual(await mounts.askMount('smb://nas/x', null, { gio }), { error: 'Impossible de monter le partage Windows : Connexion refusée' });
});

test('gvfs paths are recognised', () => {
  assert.ok(mounts.isGvfsPath(path.join(mounts.gvfsRoot(), 'smb-share:server=nas,share=photos', 'a.jpg')));
  assert.ok(!mounts.isGvfsPath('/media/me/SANDISK'));
});
