import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

interface ChainGroup {
    starter: string;
    starterType: string;
    members: string[];
}

export class ChainViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'serpent.chainView';
    private _view?: vscode.WebviewView;

    constructor(private readonly _extensionUri: vscode.Uri) {}

    resolveWebviewView(view: vscode.WebviewView) {
        this._view = view;
        view.webview.options = { enableScripts: true };

        // Handle messages from the webview
        view.webview.onDidReceiveMessage(async (msg) => {
            switch (msg.type) {
                case 'openFile':
                    if (msg.path) {
                        const fileUri = vscode.Uri.file(msg.path);
                        vscode.window.showTextDocument(fileUri);
                    }
                    break;

                case 'runFolder':
                    if (msg.path) {
                        const folderUri = vscode.Uri.file(msg.path);
                        vscode.commands.executeCommand('serpent.runFolder', folderUri);
                    }
                    break;

                case 'newFile':
                    if (msg.path && msg.ext) {
                        await this.createNewFile(msg.path, msg.ext);
                    }
                    break;

                case 'deleteFile':
                    if (msg.path) {
                        await this.deleteFile(msg.path);
                    }
                    break;

                case 'reorder':
                    if (msg.folderPath && msg.order) {
                        this.reorderFiles(msg.folderPath, msg.order);
                    }
                    break;
            }
        });

        // Update on file changes
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{impulse,repeating,chain}');
        watcher.onDidCreate(() => this.refresh());
        watcher.onDidDelete(() => this.refresh());
        watcher.onDidChange(() => this.refresh());

        vscode.window.onDidChangeActiveTextEditor(() => this.refresh());

        this.refresh();
    }

    private async createNewFile(folderPath: string, ext: string) {
        const templates: Record<string, string> = {
            '.impulse': '# impulse — runs once\n',
            '.repeating': '# repeating — loops forever\n\n^~ delay 1s\n',
            '.chain': '# chain — runs after the previous file\n'
        };

        const name = await vscode.window.showInputBox({
            prompt: `File name (without ${ext})`,
            placeHolder: '01_action'
        });
        if (!name) return;

        const filePath = path.join(folderPath, `${name}${ext}`);
        fs.writeFileSync(filePath, templates[ext] || '');
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc);
        this.refresh();
    }

    private async deleteFile(filePath: string) {
        const filename = path.basename(filePath);
        const confirm = await vscode.window.showWarningMessage(
            `Delete "${filename}"?`, { modal: true }, 'Delete'
        );
        if (confirm === 'Delete') {
            try {
                fs.unlinkSync(filePath);
                this.refresh();
                vscode.window.showInformationMessage(`Deleted: ${filename}`);
            } catch (e: any) {
                vscode.window.showErrorMessage(`Failed to delete: ${e.message}`);
            }
        }
    }

    private reorderFiles(folderPath: string, newOrder: string[]) {
        // newOrder is an array of current filenames in the desired new order.
        // We'll rename them with new numeric prefixes: 01_, 02_, 03_, etc.
        try {
            // First pass: rename all to temp names to avoid collisions
            const tempNames: { from: string; temp: string; final: string }[] = [];

            for (let i = 0; i < newOrder.length; i++) {
                const oldName = newOrder[i];
                const prefix = String(i + 1).padStart(2, '0');
                // Strip existing numeric prefix and rebuild
                const stripped = oldName.replace(/^\d+[_-]?/, '');
                const newName = `${prefix}_${stripped}`;

                if (oldName !== newName) {
                    const tempName = `__temp_${i}_${stripped}`;
                    tempNames.push({
                        from: path.join(folderPath, oldName),
                        temp: path.join(folderPath, tempName),
                        final: path.join(folderPath, newName)
                    });
                }
            }

            // Rename to temp
            for (const t of tempNames) {
                if (fs.existsSync(t.from)) {
                    fs.renameSync(t.from, t.temp);
                }
            }

            // Rename to final
            for (const t of tempNames) {
                if (fs.existsSync(t.temp)) {
                    fs.renameSync(t.temp, t.final);
                }
            }

            this.refresh();
        } catch (e: any) {
            vscode.window.showErrorMessage(`Reorder failed: ${e.message}`);
            this.refresh();
        }
    }

    refresh() {
        if (!this._view) return;
        const folders = this.findSerpentFolders();
        this._view.webview.html = this.getHtml(folders);
    }

    private findSerpentFolders(): Map<string, string[]> {
        const result = new Map<string, string[]>();
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) return result;

        for (const wsFolder of workspaceFolders) {
            this.scanDirectory(wsFolder.uri.fsPath, result);
        }
        return result;
    }

    private scanDirectory(dir: string, result: Map<string, string[]>) {
        try {
            const entries = fs.readdirSync(dir);
            const serpentFiles = entries.filter(f => /\.(impulse|repeating|chain)/.test(f));

            if (serpentFiles.length > 0) {
                serpentFiles.sort((a, b) => {
                    const numA = parseInt(a.match(/^(\d+)/)?.[1] ?? '999');
                    const numB = parseInt(b.match(/^(\d+)/)?.[1] ?? '999');
                    if (numA !== numB) return numA - numB;
                    return a.localeCompare(b);
                });
                result.set(dir, serpentFiles);
            }

            for (const entry of entries) {
                if (entry.startsWith('.') || entry === 'node_modules') continue;
                const fullPath = path.join(dir, entry);
                try {
                    if (fs.statSync(fullPath).isDirectory()) {
                        this.scanDirectory(fullPath, result);
                    }
                } catch {}
            }
        } catch {}
    }

    private groupChains(files: string[]): ChainGroup[] {
        const groups: ChainGroup[] = [];
        for (const file of files) {
            const type = this.getFileType(file);
            if (type === 'chain' && groups.length > 0) {
                groups[groups.length - 1].members.push(file);
            } else {
                groups.push({ starter: file, starterType: type, members: [] });
            }
        }
        return groups;
    }

    private getFileType(name: string): string {
        if (name.includes('.impulse')) return 'impulse';
        if (name.includes('.repeating')) return 'repeating';
        if (name.includes('.chain')) return 'chain';
        return 'impulse';
    }

    private isConditional(name: string): boolean {
        return name.includes('.conditional');
    }

    private getHtml(folders: Map<string, string[]>): string {
        let blocksHtml = '';

        if (folders.size === 0) {
            blocksHtml = '<div class="empty">No Serpent folders found</div>';
        }

        for (const [folderPath, files] of folders) {
            const folderName = path.basename(folderPath);
            const escapedFolderPath = folderPath.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

            blocksHtml += `<div class="folder" data-folder="${escapedFolderPath}">
                <div class="folder-header">
                    <span>📁 ${folderName}</span>
                    <div class="folder-actions">
                        <span class="new-btn impulse" title="New Impulse" onclick="event.stopPropagation(); vscode.postMessage({type:'newFile', path:'${escapedFolderPath}', ext:'.impulse'})">+I</span>
                        <span class="new-btn repeating" title="New Repeating" onclick="event.stopPropagation(); vscode.postMessage({type:'newFile', path:'${escapedFolderPath}', ext:'.repeating'})">+R</span>
                        <span class="new-btn chain" title="New Chain" onclick="event.stopPropagation(); vscode.postMessage({type:'newFile', path:'${escapedFolderPath}', ext:'.chain'})">+C</span>
                        <span class="run-btn" title="Run Folder" onclick="event.stopPropagation(); vscode.postMessage({type:'runFolder', path:'${escapedFolderPath}'})">▶</span>
                    </div>
                </div>
                <div class="block-list" data-folder="${escapedFolderPath}">`;

            for (const file of files) {
                const type = this.getFileType(file);
                const cond = this.isConditional(file);
                const fullPath = path.join(folderPath, file).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                blocksHtml += this.renderBlock(file, fullPath, type, cond);
            }

            blocksHtml += `</div></div>`;
        }

        return `<!DOCTYPE html>
<html>
<head>
<style>
    body {
        font-family: 'Courier New', monospace;
        background: #1a1a2e;
        color: #eee;
        padding: 8px;
        margin: 0;
    }
    .folder { margin-bottom: 16px; }
    .folder-header {
        font-size: 12px;
        font-weight: bold;
        color: #aaa;
        margin-bottom: 8px;
        text-transform: uppercase;
        letter-spacing: 1px;
        display: flex;
        justify-content: space-between;
        align-items: center;
    }
    .folder-actions { display: flex; gap: 4px; align-items: center; }
    .block-list { min-height: 20px; }
    .block {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        margin: 2px 0;
        border-radius: 2px;
        font-size: 11px;
        cursor: grab;
        position: relative;
        user-select: none;
        transition: transform 0.15s, opacity 0.15s;
    }
    .block:hover { filter: brightness(1.2); }
    .block.dragging { opacity: 0.4; transform: scale(0.95); }
    .block.drag-over { border-top: 2px solid #fff !important; margin-top: 0; }
    .block-icon {
        width: 18px; height: 18px;
        display: flex; align-items: center; justify-content: center;
        font-weight: bold; font-size: 11px; color: white; flex-shrink: 0;
    }
    .block-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .block-badge {
        font-size: 9px; padding: 1px 4px; border-radius: 2px;
        text-transform: uppercase; letter-spacing: 0.5px;
    }
    .delete-btn {
        font-size: 12px; color: #ff555588; cursor: pointer;
        padding: 0 2px; opacity: 0; transition: opacity 0.15s;
    }
    .block:hover .delete-btn { opacity: 1; }
    .delete-btn:hover { color: #ff5555; }
    /* Impulse — Orange */
    .block.impulse { background: #E8820C22; border: 1px solid #E8820C55; }
    .block.impulse .block-icon { background: #E8820C; }
    .block.impulse .block-badge { background: #E8820C33; color: #E8820C; }
    /* Repeating — Purple */
    .block.repeating { background: #9B4ECC22; border: 1px solid #9B4ECC55; }
    .block.repeating .block-icon { background: #9B4ECC; }
    .block.repeating .block-badge { background: #9B4ECC33; color: #9B4ECC; }
    /* Chain — Green */
    .block.chain { background: #4CAF5022; border: 1px solid #4CAF5055; }
    .block.chain .block-icon { background: #4CAF50; }
    .block.chain .block-badge { background: #4CAF5033; color: #4CAF50; }
    /* Conditional */
    .block.conditional::after {
        content: ''; position: absolute; top: 0; right: 0;
        width: 0; height: 0;
        border-top: 12px solid transparent;
        border-right: 12px solid rgba(255,255,255,0.15);
    }
    .empty { color: #666; font-style: italic; padding: 20px; text-align: center; }
    .run-btn {
        font-size: 10px; color: #4CAF50; cursor: pointer;
        padding: 2px 6px; border-radius: 3px; border: 1px solid #4CAF5055;
    }
    .run-btn:hover { background: #4CAF5033; }
    .new-btn {
        font-size: 9px; font-weight: bold; cursor: pointer;
        padding: 1px 4px; border-radius: 2px; opacity: 0.6;
    }
    .new-btn:hover { opacity: 1; }
    .new-btn.impulse { color: #E8820C; border: 1px solid #E8820C55; }
    .new-btn.impulse:hover { background: #E8820C33; }
    .new-btn.repeating { color: #9B4ECC; border: 1px solid #9B4ECC55; }
    .new-btn.repeating:hover { background: #9B4ECC33; }
    .new-btn.chain { color: #4CAF50; border: 1px solid #4CAF5055; }
    .new-btn.chain:hover { background: #4CAF5033; }
</style>
</head>
<body>
    ${blocksHtml}
    <script>
        const vscode = acquireVsCodeApi();

        // Click to open file
        document.querySelectorAll('.block').forEach(el => {
            el.addEventListener('click', (e) => {
                if (e.target.classList.contains('delete-btn')) return;
                const filePath = el.getAttribute('data-path');
                if (filePath) vscode.postMessage({ type: 'openFile', path: filePath });
            });
        });

        // Delete button
        document.querySelectorAll('.delete-btn').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const block = el.closest('.block');
                const filePath = block.getAttribute('data-path');
                if (filePath) vscode.postMessage({ type: 'deleteFile', path: filePath });
            });
        });

        // Drag and drop reordering
        let draggedEl = null;

        document.querySelectorAll('.block').forEach(el => {
            el.setAttribute('draggable', 'true');

            el.addEventListener('dragstart', (e) => {
                draggedEl = el;
                el.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
            });

            el.addEventListener('dragend', () => {
                el.classList.remove('dragging');
                document.querySelectorAll('.drag-over').forEach(d => d.classList.remove('drag-over'));
                draggedEl = null;
            });

            el.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (el !== draggedEl) {
                    document.querySelectorAll('.drag-over').forEach(d => d.classList.remove('drag-over'));
                    el.classList.add('drag-over');
                }
            });

            el.addEventListener('dragleave', () => {
                el.classList.remove('drag-over');
            });

            el.addEventListener('drop', (e) => {
                e.preventDefault();
                el.classList.remove('drag-over');
                if (!draggedEl || draggedEl === el) return;

                // Move the dragged element before this one in the DOM
                const list = el.closest('.block-list');
                list.insertBefore(draggedEl, el);

                // Collect new order and send to extension
                const folderPath = list.getAttribute('data-folder');
                const newOrder = Array.from(list.querySelectorAll('.block'))
                    .map(b => b.getAttribute('data-name'));

                vscode.postMessage({ type: 'reorder', folderPath, order: newOrder });
            });
        });
    </script>
</body>
</html>`;
    }

    private renderBlock(filename: string, fullPath: string, type: string, conditional: boolean): string {
        const letter = type === 'impulse' ? 'I' : type === 'repeating' ? 'R' : 'C';
        const condClass = conditional ? ' conditional' : '';
        const condBadge = conditional ? '<span class="block-badge">cond</span>' : '';

        return `<div class="block ${type}${condClass}" data-path="${fullPath}" data-name="${filename}" draggable="true">
            <div class="block-icon">${letter}</div>
            <span class="block-name">${filename}</span>
            ${condBadge}
            <span class="delete-btn" title="Delete">✕</span>
        </div>`;
    }
}
