/** Минимальный vscode для unit-тестов без extension host. */
export const Uri = {
  joinPath: (base, ...parts) => ({
    ...base,
    path: [base.path, ...parts].join('/'),
    fsPath: [base.fsPath, ...parts].join('/'),
    toString: () => `file://${[base.fsPath, ...parts].join('/')}`
  }),
  parse: (value) => ({ path: value, fsPath: value, toString: () => value })
};


export class EventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
  }
  fire(value) {
    for (const listener of this.listeners) listener(value);
  }
}
export class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}
export class RelativePattern {
  constructor(base, pattern) {
    this.base = base;
    this.pattern = pattern;
  }
}


export const workspace = {
  workspaceFolders: [],
  fs: {
    async readFile() {
      return new TextEncoder().encode('<html><body></body></html>');
    }
  },
  async findFiles(pattern) {
    const root = pattern.base?.fsPath ?? '';
    return (workspace.files ?? []).map((file) => ({
      fsPath: root === '' ? file : `${root}/${file}`
    }));
  }
};

export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 };

export const window = {
  createTreeView: () => ({ dispose() {} }),
  createWebviewPanel(viewType, title, column, options) {
    const panel = {
      viewType,
      title,
      column,
      options,
      messages: [],
      webview: {
        options: {},
        html: '',
        cspSource: 'vscode-resource:',
        asWebviewUri: (uri) => uri,
        postMessage: async (message) => {
          panel.messages.push(message);
          return true;
        },
        onDidReceiveMessage(listener) {
          panel.listener = listener;
          return { dispose() {} };
        }
      },
      reveal(columnValue, preserveFocus) {
        panel.revealArgs = [columnValue, preserveFocus];
      },
      onDidDispose(listener) {
        panel.disposeListener = listener;
        return { dispose() {} };
      },
      dispose() {
        panel.disposed = true;
      }
    };
    return panel;
  }
};

export default {
  Uri,
  workspace,
  ViewColumn,
  EventEmitter,
  TreeItem,
  RelativePattern,
  window
};

