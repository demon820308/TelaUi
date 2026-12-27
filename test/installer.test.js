'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createInstaller,
  assertAllowedDownloadUrl,
  normalizeMirror,
  withGithubMirror,
  compareSemver,
  parseSha256Sums,
  sha256File,
} = require('../installer');
const { BUILTIN_TEMPLATES } = require('../builtin-templates');

describe('installer helpers', () => {
  it('assertAllowedDownloadUrl allows GitHub HTTPS hosts and rejects others', () => {
    assert.equal(assertAllowedDownloadUrl('https://github.com/sfumato-ai/tela/releases/latest').hostname, 'github.com');
    assert.throws(() => assertAllowedDownloadUrl('http://github.com/sfumato-ai/tela'), /不允许/);
    assert.throws(() => assertAllowedDownloadUrl('https://evil.example.com/a.zip'), /不允许/);
  });

  it('normalizeMirror accepts allowlisted mirrors and rejects unknown ones', () => {
    assert.equal(normalizeMirror(undefined), undefined);
    assert.equal(normalizeMirror(''), '');
    assert.equal(normalizeMirror('https://ghfast.top/'), 'https://ghfast.top');
    assert.equal(normalizeMirror('https://evil.example.com'), null);
  });

  it('withGithubMirror rewrites only github.com URLs when mirror is set', () => {
    const raw = 'https://github.com/sfumato-ai/tela/releases/latest/download/a.zip';
    assert.equal(withGithubMirror(raw, ''), raw);
    assert.equal(withGithubMirror(raw, 'https://ghfast.top'), `https://ghfast.top/${raw}`);
    assert.equal(withGithubMirror('https://api.github.com/repos/a/b', 'https://ghfast.top'), 'https://api.github.com/repos/a/b');
  });

  it('compareSemver compares major/minor/patch accurately', () => {
    assert.equal(compareSemver('v0.6.1', '0.5.25'), 1);
    assert.equal(compareSemver('0.6.1', '0.6.1'), 0);
    assert.equal(compareSemver('0.5.25', '0.6.1'), -1);
    assert.equal(compareSemver('invalid', '0.6.1'), null);
  });

  it('parseSha256Sums and sha256File verify SHA256SUMS.txt entries accurately', async () => {
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    const sums = [
      '# release checksums',
      `${expected}  tela-windows-x86_64-cu134.zip`,
      '0000000000000000000000000000000000000000000000000000000000000000 *tela-windows-x86_64-cu128.zip',
    ].join('\n');
    assert.equal(parseSha256Sums(sums, 'tela-windows-x86_64-cu134.zip'), expected);
    assert.equal(parseSha256Sums(sums, 'missing.zip'), null);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-sha-test-'));
    try {
      const f = path.join(tmp, 'sample.bin');
      fs.writeFileSync(f, 'abc');
      assert.equal(await sha256File(f), expected);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('createInstaller starts in idle state and no longer exposes custom patch installer', () => {
    const inst = createInstaller({ jobs: {}, execQuick: async () => ({ ok: false, out: '' }) });
    assert.equal(inst.getInstallTask().state, 'idle');
    assert.equal(inst.runCustomPatchInstall, undefined);
  });
});

describe('BUILTIN_TEMPLATES integrity', () => {
  it('contains unique IDs and valid snapshot structures', () => {
    assert.ok(Array.isArray(BUILTIN_TEMPLATES) && BUILTIN_TEMPLATES.length > 0);
    const ids = new Set();
    for (const t of BUILTIN_TEMPLATES) {
      assert.ok(t.id && typeof t.id === 'string');
      assert.ok(!ids.has(t.id), `duplicate template id: ${t.id}`);
      ids.add(t.id);
      assert.ok(t.name && t.scenario && t.builtin === true);
      assert.ok(t.snapshot && typeof t.snapshot === 'object' && t.snapshot.form);
    }
  });
});
