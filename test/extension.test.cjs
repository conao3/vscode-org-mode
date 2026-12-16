const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const manifest = require('../package.json');

function loadExtension(t) {
  const clients = [];
  const commands = new Map();
  const errors = [];
  const notices = [];
  const events = [];
  const subscriptions = [];
  const settings = {};
  const State = { Running: 2, Starting: 3, StartFailed: 4, Stopped: 1 };
  let start = async () => {};
  class LanguageClient {
    constructor(id, name, options, clientOptions) {
      Object.assign(this, { options, clientOptions, state: State.Stopped });
      clients.push(this);
    }
    createDefaultErrorHandler() {
      return { error() {}, closed() { return { action: 1 }; } };
    }
    async start() {
      this.state = State.Starting;
      events.push('start');
      try {
        await start(this);
        this.state = State.Running;
      } catch (error) {
        this.state = State.StartFailed;
        throw error;
      }
    }
    async dispose() {
      events.push('dispose');
      if (this.state === State.StartFailed) throw new Error('Client is not running');
      this.state = State.Stopped;
    }
  }
  const output = { error: (...args) => errors.push(args[0]), show() {}, dispose() {} };
  const vscode = {
    window: {
      createOutputChannel() { return output; },
      showInformationMessage(message) { notices.push(message); },
      async showErrorMessage(message) { notices.push(message); },
    },
    workspace: { getConfiguration: () => ({ get: (name, fallback) => settings[name] ?? fallback }) },
    commands: {
      registerCommand: (name, callback) => {
        commands.set(name, callback);
        return { dispose: () => commands.delete(name) };
      },
    },
  };
  const file = require.resolve('../' + manifest.main);
  const originalLoad = Module._load;
  Module._load = function (name, ...args) {
    if (name === 'vscode') return vscode;
    if (name === 'vscode-languageclient/node') return { CloseAction: { DoNotRestart: 1 }, LanguageClient, State };
    return originalLoad.call(this, name, ...args);
  };
  let extension;
  try {
    extension = require(file);
  } finally {
    Module._load = originalLoad;
    delete require.cache[file];
  }
  t.after(async () => {
    await extension.deactivate();
    for (const subscription of subscriptions) subscription.dispose();
  });
  return {
    activate: () => extension.activate({ subscriptions }),
    deactivate: extension.deactivate,
    clients, commands, errors, events, notices, settings, subscriptions,
    setStart: fn => { start = fn; },
  };
}
const restartCommand = 'org-mode.restartLanguageServer';

test('the extension registers commands, keeps Hello, and disposes the default client', async t => {
  const app = loadExtension(t);
  app.activate();
  const [client] = app.clients;
  assert.deepEqual(client.options, { command: 'lsp-org-mode', args: [], options: { shell: false } });
  assert.deepEqual(client.clientOptions.documentSelector, [{ scheme: 'file', language: 'org-mode' }]);
  app.commands.get('org-mode.hello')();
  assert.deepEqual(app.notices, ['Hello, world!']);
  assert.equal(app.subscriptions.length, 3);
  await app.deactivate();
  await app.deactivate();
  assert.deepEqual(app.events, ['start', 'dispose']);
});

test('concurrent restart commands share one replacement and reread settings', async t => {
  const app = loadExtension(t);
  app.activate();
  app.settings['server.command'] = 'alternate-server';
  app.settings['server.args'] = ['--flag', 'two words'];
  const restart = app.commands.get(restartCommand);
  const first = restart();
  assert.equal(restart(), first);
  await first;
  assert.deepEqual(app.events, ['start', 'dispose', 'start']);
  assert.deepEqual(app.clients[1].options, {
    command: 'alternate-server', args: ['--flag', 'two words'], options: { shell: false },
  });
});

test('a failed startup is caught and can recover through the restart command', async t => {
  const app = loadExtension(t);
  app.setStart(async () => { throw new Error('missing executable'); });
  app.activate();
  await new Promise(setImmediate);
  assert.match(app.errors.join('\n'), /missing executable.*Restart Language Server/);
  app.setStart(async () => {});
  await app.commands.get(restartCommand)();
  assert.deepEqual(app.events, ['start', 'dispose', 'start']);
});

test('invalid settings never spawn a client and report a readable error', t => {
  const app = loadExtension(t);
  app.settings['server.command'] = ' ';
  app.activate();
  assert.equal(app.clients.length, 0);
  return new Promise(setImmediate).then(() => assert.match(app.notices[0], /org-mode\.server\.command/));
});

test('deactivation cancels a pending startup and prevents a queued restart', async t => {
  const app = loadExtension(t);
  app.setStart(client => new Promise((_, reject) => {
    client.serverProcess = { kill: () => reject(new Error('cancelled')) };
  }));
  app.activate();
  const restart = app.commands.get(restartCommand)();
  await app.deactivate();
  await restart;
  assert.deepEqual(app.events, ['start', 'dispose']);
  assert.deepEqual(app.errors, []);
});
