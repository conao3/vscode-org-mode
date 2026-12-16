// A minimal stdio server for the extension-host smoke test.
const { appendFileSync } = require('node:fs');
const protocol = require(require.resolve('vscode-languageserver-protocol/node', {
  paths: [require.resolve('vscode-languageclient/node')],
}));
const connection = protocol.createProtocolConnection(process.stdin, process.stdout);
connection.onRequest('initialize', () => ({
  capabilities: { textDocumentSync: 1, completionProvider: {} },
}));
connection.onRequest('textDocument/completion', () => [
  { label: `${process.argv[2]} (PID ${process.pid})` },
]);
connection.onRequest('shutdown', () => {
  appendFileSync(process.argv[3], process.pid + '\n');
  return null;
});
connection.onNotification('exit', () => process.exit(0));
connection.listen();
