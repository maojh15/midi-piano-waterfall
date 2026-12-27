const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const wrapper = path.join(__dirname, '../scripts/omr.sh');
function fixture(silent = false, exitStatus = 0) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pianostream-omr-test-'));
  const executable = path.join(directory, 'fake-audiveris');
  fs.writeFileSync(executable, `#!/bin/sh
set -eu
output=
previous=
for argument in "$@"; do
  if [ "$previous" = '-output' ]; then output=$argument; fi
  previous=$argument
done
printf '%s\\n' "$@" > "$output/arguments.txt"
printf 'recognition project\\n' > "$output/score.omr"
${silent ? '' : "printf '%s\\n' '<score-partwise version=\"4.0\"></score-partwise>' > \"$output/recognized.xml\""}
exit ${exitStatus}
`, {mode: 0o700});
  const pdf = path.join(directory, 'input.pdf');
  fs.writeFileSync(pdf, '%PDF synthetic wrapper fixture');
  return {directory, executable, pdf, output: path.join(directory, 'new-output')};
}
const environment = executable => ({...process.env, AUDIVERIS_BIN: executable});

test('OMR wrapper passes paths as arguments, refuses overwrite and preserves correction project', t => {
  const item = fixture();
  t.after(() => fs.rmSync(item.directory, {recursive: true, force: true}));
  const run = spawnSync(wrapper, [item.pdf, item.output], {env: environment(item.executable), encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /automatic OMR, proofreading required/);
  assert.ok(fs.existsSync(path.join(item.output, 'score.omr')));
  const args = fs.readFileSync(path.join(item.output, 'arguments.txt'), 'utf8');
  for (const expected of ['-batch', '-transcribe', '-save', '-export', '-output', '--', item.pdf,
    'org.audiveris.omr.sheet.BookManager.useCompression=false']) assert.ok(args.includes(expected), expected);
  const again = spawnSync(wrapper, [item.pdf, item.output], {env: environment(item.executable), encoding: 'utf8'});
  assert.equal(again.status, 2);
  assert.match(again.stderr, /Refusing to overwrite/);
});

test('OMR wrapper does not treat a zero exit status without new MusicXML as success', t => {
  const item = fixture(true);
  t.after(() => fs.rmSync(item.directory, {recursive: true, force: true}));
  const run = spawnSync(wrapper, [item.pdf, item.output], {env: environment(item.executable), encoding: 'utf8'});
  assert.equal(run.status, 1);
  assert.match(run.stderr, /found 0/);
  assert.ok(fs.existsSync(path.join(item.output, 'score.omr')));
});

test('OMR wrapper preserves failed-process artifacts but returns the nonzero status', t => {
  const item = fixture(false, 23);
  t.after(() => fs.rmSync(item.directory, {recursive: true, force: true}));
  const run = spawnSync(wrapper, [item.pdf, item.output], {env: environment(item.executable), encoding: 'utf8'});
  assert.equal(run.status, 23);
  assert.match(run.stderr, /recognition failed/);
  assert.doesNotMatch(run.stdout, /proofreading required/);
  assert.ok(fs.existsSync(path.join(item.output, 'recognized.xml')));
});

test('OMR wrapper requires an explicit executable and a PDF path', () => {
  const env = {...process.env};
  delete env.AUDIVERIS_BIN;
  const missing = spawnSync(wrapper, ['/does/not/exist.pdf'], {env, encoding: 'utf8'});
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Set AUDIVERIS_BIN/);
  const noPdf = spawnSync(wrapper, ['/does/not/exist.pdf'], {env: environment('/bin/sh'), encoding: 'utf8'});
  assert.equal(noPdf.status, 2);
  assert.match(noPdf.stderr, /PDF not found/);
});
