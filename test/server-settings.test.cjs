const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const manifest = require('../package.json');
const { defaultServerCommand, serverSettings } = require('../dist/server-settings.js');

test('configuration defaults preserve PATH lookup and use no arguments', () => {
  const properties = manifest.contributes.configuration.properties;
  assert.equal(properties['org-mode.server.command'].default, defaultServerCommand);
  assert.equal(properties['org-mode.server.command'].scope, 'machine');
  assert.equal(properties['org-mode.server.args'].scope, 'machine');
  assert.deepEqual(serverSettings(defaultServerCommand, properties['org-mode.server.args'].default),
    { command: 'lsp-org-mode', args: [] });
});

test('absolute paths with spaces and literal arguments are not split', () => {
  const command = path.resolve('executable dir', 'lsp-org-mode');
  const args = ['--label', 'two words', ''];
  const result = serverSettings(command, args);
  assert.deepEqual(result, { command, args });
  assert.notEqual(result.args, args);
});

test('malformed commands and arguments name the setting to fix', () => {
  for (const command of [null, '', '   ', 'bad\0command', './bin/lsp-org-mode']) {
    assert.throws(() => serverSettings(command, []), /org-mode\.server\.command/);
  }
  for (const args of [null, '--flag', [42], ['bad\0arg']]) {
    assert.throws(() => serverSettings(defaultServerCommand, args), /org-mode\.server\.args/);
  }
});

test('the VS Code API types match the minimum supported VS Code version', () => {
  assert.equal(`^${manifest.devDependencies['@types/vscode']}`, manifest.engines.vscode);
});
