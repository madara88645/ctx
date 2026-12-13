import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { snapshotDir, diffSnapshots, FILE_CAP } from '../src/fingerprint.mjs';

test('fingerprint - snapshotDir walks files and filters ignores', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-"));
  try {
    // Create files as requested
    fs.writeFileSync(path.join(tempDir, 'a.txt'), 'content of a.txt');

    fs.mkdirSync(path.join(tempDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'sub', 'b.txt'), 'content of b.txt');

    fs.mkdirSync(path.join(tempDir, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'sub', 'deep', 'c.txt'), 'content of c.txt');

    fs.mkdirSync(path.join(tempDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'node_modules', 'x.js'), 'content of x.js');

    fs.writeFileSync(path.join(tempDir, '.DS_Store'), 'some system data');

    // Run snapshot
    const result = snapshotDir(tempDir);

    // Assert: exact sorted key list ["a.txt","sub/b.txt","sub/deep/c.txt"]
    const keys = Object.keys(result.files);
    assert.deepStrictEqual(keys, ["a.txt", "sub/b.txt", "sub/deep/c.txt"]);

    // Assert: each value equals the real `${size}:${floor(mtimeMs)}` from fs.statSync
    for (const key of keys) {
      const absPath = path.join(tempDir, key);
      const stat = fs.statSync(absPath);
      const expectedValue = `${stat.size}:${Math.floor(stat.mtimeMs)}`;
      assert.strictEqual(result.files[key], expectedValue);
    }

    // Assert truncated is false
    assert.strictEqual(result.truncated, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fingerprint - empty temp dir', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-"));
  try {
    const result = snapshotDir(tempDir);
    assert.deepStrictEqual(result, { files: {}, truncated: false, skipped: 0 });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fingerprint - skip symbolic links entirely', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-"));
  try {
    fs.writeFileSync(path.join(tempDir, 'a.txt'), 'hello');
    
    // Create symlink
    fs.symlinkSync(path.join(tempDir, 'a.txt'), path.join(tempDir, 'link.txt'));

    const result = snapshotDir(tempDir);
    assert.deepStrictEqual(Object.keys(result.files), ['a.txt']);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fingerprint - truncate at 5000 files', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-"));
  try {
    // Write 5005 files.
    for (let i = 0; i < 5005; i++) {
      // pad with leading zeros to maintain deterministic alphabetical order
      const name = `file_${String(i).padStart(5, '0')}.txt`;
      fs.writeFileSync(path.join(tempDir, name), 'x');
    }
    const result = snapshotDir(tempDir);
    assert.strictEqual(result.truncated, true);
    assert.strictEqual(Object.keys(result.files).length, 5000);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fingerprint - unreadable root is skipped, not thrown', () => {
  const missing = path.join(os.tmpdir(), 'ctx-test-does-not-exist-' + process.pid);
  const result = snapshotDir(missing);
  assert.deepStrictEqual(result, { files: {}, truncated: false, skipped: 1 });
});

test('fingerprint - unreadable subdirectory is skipped, siblings still tracked', (t) => {
  if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
    // chmod is a no-op on Windows and root ignores it, so the error never fires.
    t.skip('needs a POSIX non-root user');
    return;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctx-test-"));
  const locked = path.join(tempDir, 'locked');
  try {
    fs.writeFileSync(path.join(tempDir, 'a.txt'), 'hello');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'b.txt'), 'hidden');
    fs.chmodSync(locked, 0o000);

    const result = snapshotDir(tempDir);
    assert.deepStrictEqual(Object.keys(result.files), ['a.txt']);
    assert.strictEqual(result.skipped, 1);
  } finally {
    fs.chmodSync(locked, 0o700);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('fingerprint - diffSnapshots empty -> some', () => {
  const result = diffSnapshots({}, {"a": "1:1"});
  assert.deepStrictEqual(result, { added: ["a"], removed: [], modified: [] });
});

test('fingerprint - diffSnapshots some -> empty', () => {
  const result = diffSnapshots({"a": "1:1"}, {});
  assert.deepStrictEqual(result, { added: [], removed: ["a"], modified: [] });
});

test('fingerprint - diffSnapshots modified', () => {
  const result = diffSnapshots({"a": "1:1"}, {"a": "2:1"});
  assert.deepStrictEqual(result, { added: [], removed: [], modified: ["a"] });
});

test('fingerprint - diffSnapshots mixed case with >= 2 entries per category', () => {
  const oldFiles = {
    "unchanged2.txt": "60:6000",
    "modified2.txt": "40:4000",
    "removed2.txt": "20:2000",
    "removed1.txt": "10:1000",
    "modified1.txt": "30:3000",
    "unchanged1.txt": "50:5000"
  };
  const newFiles = {
    "added2.txt": "80:8000",
    "unchanged1.txt": "50:5000",
    "modified1.txt": "35:3000",
    "unchanged2.txt": "60:6000",
    "added1.txt": "70:7000",
    "modified2.txt": "45:4000"
  };
  const result = diffSnapshots(oldFiles, newFiles);
  assert.deepStrictEqual(result, {
    added: ["added1.txt", "added2.txt"],
    removed: ["removed1.txt", "removed2.txt"],
    modified: ["modified1.txt", "modified2.txt"]
  });
});

test('fingerprint - diffSnapshots null and undefined', () => {
  const result = diffSnapshots(null, undefined);
  assert.deepStrictEqual(result, { added: [], removed: [], modified: [] });
});


test('cap coverage uses depth-first entry order, not flat path order or insertion order', () => {
  // The subtree a/ is walked before a.txt, even though "." sorts before "/".
  const before = { 'a/z': '1', 'Z': '1' };
  const after = { 'a.txt': '1', 'a/b': '1', 'a/z': '2' };
  assert.deepStrictEqual(diffSnapshots(before, after, { oldTruncated: true }), {
    added: ['a/b'], removed: ['Z'], modified: ['a/z']
  });
  assert.deepStrictEqual(diffSnapshots(after, before, { newTruncated: true }), {
    added: ['Z'], removed: ['a/b'], modified: ['a/z']
  });
});

test('a legacy snapshot at the cap is conservative unless known to be complete', () => {
  const files = Object.fromEntries(Array.from({ length: FILE_CAP }, (_, i) => [String(i), '1']));
  const next = { ...files, z: '1' };
  assert.deepStrictEqual(diffSnapshots(files, next).added, []);
  assert.deepStrictEqual(diffSnapshots(files, next, { oldTruncated: false }).added, ['z']);
});
