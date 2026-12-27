import { posix } from "node:path";
import { vi } from "vitest";

type Listener<T> = (event: T) => unknown;

export class Disposable {
  static from(...items: { dispose(): unknown }[]): Disposable {
    return new Disposable(() => items.forEach((item) => item.dispose()));
  }
  constructor(private readonly callOnDispose: () => unknown) {}
  dispose(): void {
    this.callOnDispose();
  }
}

export class EventEmitter<T> {
  private listeners = new Set<Listener<T>>();
  readonly event = (listener: Listener<T>): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };
  fire(event: T): void {
    [...this.listeners].forEach((listener) => listener(event));
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly path: string,
    private readonly hierarchical = true,
  ) {}
  static file(fsPath: string): Uri {
    return new Uri("file", fsPath);
  }
  static parse(value: string): Uri {
    const match = /^([a-z][\w+.-]*):(\/\/)?(.*)$/i.exec(value);
    if (!match) {
      return new Uri("file", value);
    }
    const [, scheme, slashes, rest] = match;
    return new Uri(
      scheme!,
      scheme === "file" ? decodeURIComponent(rest!) : rest!,
      slashes !== undefined,
    );
  }
  static joinPath(base: Uri, ...segments: string[]): Uri {
    return new Uri(base.scheme, posix.join(base.path, ...segments), base.hierarchical);
  }
  get fsPath(): string {
    return this.path;
  }
  toString(): string {
    return `${this.scheme}:${this.hierarchical ? "//" : ""}${this.path}`;
  }
}

export class Range {
  constructor(
    readonly startLine: number,
    readonly startCharacter: number,
    readonly endLine: number,
    readonly endCharacter: number,
  ) {}
}

export class CancellationTokenSource {
  readonly token = { isCancellationRequested: false };
  cancel(): void {
    this.token.isCancellationRequested = true;
  }
  dispose(): void {}
}

export class SemanticTokens {
  constructor(readonly data: Uint32Array) {}
}

export class SemanticTokensLegend {
  constructor(
    readonly tokenTypes: string[],
    readonly tokenModifiers: string[],
  ) {}
}

export enum ViewColumn {
  Active = -1,
  Beside = -2,
  One = 1,
  Two = 2,
}

export interface MockTextDocument {
  uri: Uri;
  languageId: string;
  version: number;
  getText(): string;
}

export function createTextDocument(
  uri: Uri,
  text = "",
  options: { languageId?: string; version?: number } = {},
): MockTextDocument {
  return {
    uri,
    languageId: options.languageId ?? "bml",
    version: options.version ?? 1,
    getText: () => text,
  };
}

export interface MockWebviewPanel {
  title: string;
  iconPath: unknown;
  active: boolean;
  viewType: string;
  webview: {
    html: string;
    options: { enableScripts?: boolean; localResourceRoots?: Uri[] };
    cspSource: string;
    asWebviewUri(uri: Uri): Uri;
    postMessage: ReturnType<typeof vi.fn>;
    onDidReceiveMessage(listener: Listener<unknown>): Disposable;
  };
  reveal: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  onDidDispose(listener: Listener<void>): Disposable;
  onDidChangeViewState(listener: Listener<{ webviewPanel: MockWebviewPanel }>): Disposable;
  /** Test helpers. */
  receive(message: unknown): void;
  setActive(active: boolean): void;
}

export function createWebviewPanel(viewType = "blockml.preview"): MockWebviewPanel {
  const messages = new EventEmitter<unknown>();
  const disposed = new EventEmitter<void>();
  const viewState = new EventEmitter<{ webviewPanel: MockWebviewPanel }>();
  let isDisposed = false;
  const panel: MockWebviewPanel = {
    title: "",
    iconPath: undefined,
    active: true,
    viewType,
    webview: {
      html: "",
      options: {},
      cspSource: "vscode-webview://test",
      asWebviewUri: (uri) => Uri.parse(`vscode-webview://test${uri.path}`),
      postMessage: vi.fn(async () => true),
      onDidReceiveMessage: messages.event,
    },
    reveal: vi.fn(),
    dispose: vi.fn(() => {
      if (!isDisposed) {
        isDisposed = true;
        disposed.fire();
      }
    }),
    onDidDispose: disposed.event,
    onDidChangeViewState: viewState.event,
    receive: (message) => messages.fire(message),
    setActive: (active) => {
      panel.active = active;
      viewState.fire({ webviewPanel: panel });
    },
  };
  return panel;
}

export interface MockExtension {
  id: string;
  extensionUri: Uri;
  packageJSON: Record<string, unknown>;
  isActive: boolean;
  activate: ReturnType<typeof vi.fn>;
}

export function createExtension(
  id: string,
  contributes: Record<string, unknown> = {},
): MockExtension {
  const extension: MockExtension = {
    id,
    extensionUri: Uri.file(`/extensions/${id}`),
    packageJSON: { contributes },
    isActive: false,
    activate: vi.fn(async () => {
      extension.isActive = true;
    }),
  };
  return extension;
}

const configuration = new Map<string, unknown>();
const configurationChanged = new EventEmitter<{ affectsConfiguration(key: string): boolean }>();
const textDocumentChanged = new EventEmitter<{ document: MockTextDocument }>();
const activeEditorChanged = new EventEmitter<unknown>();
const extensionsChanged = new EventEmitter<void>();
const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();

export const workspace = {
  textDocuments: [] as MockTextDocument[],
  workspaceFolders: undefined as
    | { uri: Uri; name: string; index: number }[]
    | undefined,
  getConfiguration: (section: string) => ({
    get: <T>(key: string, fallback: T): T => {
      const fullKey = `${section}.${key}`;
      return configuration.has(fullKey) ? (configuration.get(fullKey) as T) : fallback;
    },
  }),
  onDidChangeConfiguration: configurationChanged.event,
  onDidChangeTextDocument: textDocumentChanged.event,
  fs: {
    writeFile: vi.fn(async (_uri: Uri, _content: Uint8Array) => undefined),
  },
};

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export const window = {
  activeTextEditor: undefined as { document: MockTextDocument } | undefined,
  visibleTextEditors: [] as { document: MockTextDocument; viewColumn?: ViewColumn }[],
  onDidChangeActiveTextEditor: activeEditorChanged.event,
  createWebviewPanel: vi.fn(() => createWebviewPanel()),
  registerWebviewPanelSerializer: vi.fn(() => new Disposable(() => {})),
  showTextDocument: vi.fn(async () => undefined),
  showInformationMessage: vi.fn(async () => undefined),
  showWarningMessage: vi.fn(async () => undefined),
  showErrorMessage: vi.fn(async () => undefined),
  showQuickPick: vi.fn(async () => undefined),
  showInputBox: vi.fn(async () => undefined as string | undefined),
  showOpenDialog: vi.fn(async () => undefined as Uri[] | undefined),
  showSaveDialog: vi.fn(async (): Promise<Uri | undefined> => undefined),
  withProgress: vi.fn(async (_options: unknown, task: () => Promise<unknown>) => task()),
  createOutputChannel: vi.fn((_name: string) => ({
    appendLine: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  })),
};

export const commands = {
  handlers: registeredCommands,
  registerCommand: vi.fn((id: string, handler: (...args: unknown[]) => unknown) => {
    registeredCommands.set(id, handler);
    return new Disposable(() => registeredCommands.delete(id));
  }),
  executeCommand: vi.fn(async (id: string, ...args: unknown[]) => {
    return registeredCommands.get(id)?.(...args);
  }),
};

export const extensions = {
  all: [] as MockExtension[],
  onDidChange: extensionsChanged.event,
};

export const languages = {
  registerDocumentSemanticTokensProvider: vi.fn(() => new Disposable(() => {})),
};

/** Test-only controls for the mock. */
export const mock = {
  setConfiguration(key: string, value: unknown): void {
    configuration.set(key, value);
    configurationChanged.fire({
      affectsConfiguration: (section) => key === section || key.startsWith(`${section}.`),
    });
  },
  changeTextDocument(document: MockTextDocument): void {
    textDocumentChanged.fire({ document });
  },
  setActiveEditor(document: MockTextDocument | undefined): void {
    window.activeTextEditor = document ? { document } : undefined;
    activeEditorChanged.fire(window.activeTextEditor);
  },
  changeExtensions(list: MockExtension[]): void {
    extensions.all = list;
    extensionsChanged.fire();
  },
  command(id: string): ((...args: unknown[]) => unknown) | undefined {
    return registeredCommands.get(id);
  },
  setWorkspaceFolders(paths: string[] | undefined): void {
    workspace.workspaceFolders = paths?.map((fsPath, index) => ({
      uri: Uri.file(fsPath),
      name: fsPath.split("/").at(-1) ?? fsPath,
      index,
    }));
  },
  reset(): void {
    configuration.clear();
    registeredCommands.clear();
    workspace.textDocuments = [];
    workspace.workspaceFolders = undefined;
    window.activeTextEditor = undefined;
    window.visibleTextEditors = [];
    extensions.all = [];
    window.createWebviewPanel.mockImplementation(() => createWebviewPanel());
  },
};
