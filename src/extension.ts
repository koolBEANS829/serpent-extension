import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ChainViewProvider } from './chainView';

let serpentTerminal: vscode.Terminal | null = null;

export function activate(context: vscode.ExtensionContext) {

    // Clean up terminal reference when it's closed
    vscode.window.onDidCloseTerminal((t) => {
        if (t === serpentTerminal) {
            serpentTerminal = null;
        }
    });

    // Run Folder command
    context.subscriptions.push(
        vscode.commands.registerCommand('serpent.runFolder', async (uri?: vscode.Uri) => {
            // If no URI (command palette), ask user to pick a folder
            if (!uri) {
                const folders = vscode.workspace.workspaceFolders;
                if (!folders) {
                    vscode.window.showErrorMessage('No workspace open');
                    return;
                }
                const picked = await vscode.window.showOpenDialog({
                    canSelectFolders: true,
                    canSelectFiles: false,
                    canSelectMany: false,
                    openLabel: 'Run Serpent Folder'
                });
                if (!picked || picked.length === 0) return;
                uri = picked[0];
            }

            let folderPath = uri.fsPath;
            if (fs.statSync(folderPath).isFile()) {
                folderPath = path.dirname(folderPath);
            }
            const engineRoot = findEngineRoot(folderPath);

            if (!engineRoot) {
                vscode.window.showErrorMessage('Could not find serpent-engine (executor.ts) in workspace');
                return;
            }

            const relativeFolder = path.relative(engineRoot, folderPath);

            // Kill existing terminal if running
            if (serpentTerminal) {
                serpentTerminal.dispose();
                serpentTerminal = null;
            }

            // Create a new terminal
            serpentTerminal = vscode.window.createTerminal({
                name: 'Serpent 🐍',
                cwd: engineRoot,
                iconPath: new vscode.ThemeIcon('play')
            });

            serpentTerminal.show();
            serpentTerminal.sendText(`echo "\\n[serpent] ▶ Running: ${path.basename(folderPath)}" && npx ts-node -e "const { runFolder } = require('./executor'); runFolder('${relativeFolder.replace(/\\/g, '/')}', console.log);"`);
        })
    );

    // Stop command
    context.subscriptions.push(
        vscode.commands.registerCommand('serpent.stop', () => {
            if (!serpentTerminal) {
                vscode.window.showInformationMessage('No Serpent process running.');
                return;
            }
            serpentTerminal.dispose();
            serpentTerminal = null;
            vscode.window.showInformationMessage('Serpent: Stopped');
        })
    );

    // New file templates
    const fileTemplates: Record<string, { ext: string; content: string }> = {
        'serpent.newImpulse': {
            ext: '.impulse',
            content: '# impulse — runs once\n'
        },
        'serpent.newRepeating': {
            ext: '.repeating',
            content: '# repeating — loops forever\n\n^~ delay 1s\n'
        },
        'serpent.newChain': {
            ext: '.chain',
            content: '# chain — runs after the previous file\n'
        }
    };

    for (const [command, template] of Object.entries(fileTemplates)) {
        context.subscriptions.push(
            vscode.commands.registerCommand(command, async (uri?: vscode.Uri) => {
                const targetPath = uri?.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                if (!targetPath) return;

                const folderPath = fs.statSync(targetPath).isFile() ? path.dirname(targetPath) : targetPath;

                const name = await vscode.window.showInputBox({
                    prompt: `File name (without extension)`,
                    placeHolder: `01_action`
                });
                if (!name) return;

                const filePath = path.join(folderPath, `${name}${template.ext}`);
                fs.writeFileSync(filePath, template.content);
                const doc = await vscode.workspace.openTextDocument(filePath);
                await vscode.window.showTextDocument(doc);
            })
        );
    }

    // Chain View sidebar
    const chainViewProvider = new ChainViewProvider(context.extensionUri);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(ChainViewProvider.viewType, chainViewProvider)
    );

    console.log('[serpent] Extension activated');
}

function findEngineRoot(startPath: string): string | null {
    // Walk up from the folder to find where executor.ts lives
    let current = startPath;
    for (let i = 0; i < 5; i++) {
        if (fs.existsSync(path.join(current, 'executor.ts'))) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }

    // Also check workspace folders
    const folders = vscode.workspace.workspaceFolders;
    if (folders) {
        for (const folder of folders) {
            if (fs.existsSync(path.join(folder.uri.fsPath, 'executor.ts'))) {
                return folder.uri.fsPath;
            }
        }
    }

    return null;
}

export function deactivate() {
    if (serpentTerminal) {
        serpentTerminal.dispose();
        serpentTerminal = null;
    }
}
