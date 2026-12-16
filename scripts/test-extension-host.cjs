const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async function () {
  const extension = vscode.extensions.all.find(candidate => candidate.extensionPath === path.resolve(__dirname, '..'));
  assert.ok(extension, 'The development extension was found');
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'Open a scratch workspace containing smoke.org');
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, 'smoke.org'));
  assert.equal(doc.languageId, 'org-mode');
  await vscode.window.showTextDocument(doc);
  await extension.activate();

  const completionLabel = async () => {
    const until = Date.now() + 20_000;
    while (Date.now() < until) {
      const completion = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(0, 0));
      const label = completion?.items
        .map(item => typeof item.label === 'string' ? item.label : item.label.label)
        .find(item => /^two words \(PID \d+\)$/.test(item));
      if (label) return label;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail('The configured stdio server did not contribute its completion');
  };

  const before = await completionLabel();
  await vscode.commands.executeCommand('org-mode.restartLanguageServer');
  const after = await completionLabel();
  assert.notEqual(after, before, 'Restart must launch a different language server process');
  const shutdowns = vscode.Uri.joinPath(folder.uri, 'smoke-shutdowns.txt');
  const shutdownPids = async () => Buffer.from(await vscode.workspace.fs.readFile(shutdowns)).toString().trim().split('\n');
  const pid = label => /PID (\d+)/.exec(label)[1];
  assert.deepEqual(await shutdownPids(), [pid(before)], 'Restart shuts down the old server');
  await require(path.join(extension.extensionPath, extension.packageJSON.main)).deactivate();
  assert.deepEqual(await shutdownPids(), [pid(before), pid(after)], 'Deactivation shuts down the replacement server');
  const result = 'VS Code extension-host smoke test passed: .org registration, literal argv, completion, restart and shutdown\n';
  await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(folder.uri, 'smoke-result.txt'), Buffer.from(result));
  console.log(result.trim());
};
