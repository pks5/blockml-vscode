import * as path from "node:path";
import {
  Disposable,
  Range,
  Uri,
  ViewColumn,
  commands,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
  type WebviewPanel,
} from "vscode";
import type { SourceLocation } from "@blockml/bom" with { "resolution-mode": "import" };
import {
  API_VERSION,
  type BlockModel,
  type BlockmlExtensionApi,
  type PreviewHostProvider,
  type SaveFileOptions,
} from "../api";
import { BlockModelClient } from "./blockModelClient";
import {
  BlockPreview,
  PREVIEW_VIEW_TYPE,
  type BlockPreviewHost,
  type PreviewPanelState,
} from "./blockPreview";
import { RendererRegistry, type RegisteredRenderer } from "./rendererRegistry";

const AVAILABLE_CONTEXT_KEY = "blockml.previewAvailable";
const ACTIONS_CONTEXT_KEY = "blockml.previewHasActions";

function isBml(document: TextDocument | undefined): document is TextDocument {
  return document?.languageId === "bml";
}

function isSaveFileOptions(value: unknown): value is SaveFileOptions {
  const options = value as Partial<SaveFileOptions> | undefined;
  return (
    typeof options?.suggestedName === "string" &&
    options.suggestedName.length > 0 &&
    (typeof options.data === "string" ||
      options.data instanceof Uint8Array ||
      options.data instanceof ArrayBuffer) &&
    (options.filters === undefined ||
      (typeof options.filters === "object" &&
        Object.values(options.filters).every(
          (extensions) =>
            Array.isArray(extensions) && extensions.every((ext) => typeof ext === "string"),
        )))
  );
}

function toBytes(data: SaveFileOptions["data"]): Uint8Array {
  if (typeof data === "string") {
    return new TextEncoder().encode(data);
  }
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function updateDelay(): number {
  return workspace.getConfiguration("blockml.preview").get<number>("updateDelay", 300);
}

function isSourceLocation(value: unknown): value is SourceLocation {
  const location = value as Partial<SourceLocation> | undefined;
  return typeof location?.line === "number" && typeof location.column === "number";
}

/** Owns all BlockML previews, their commands, and the add-on API. */
export class PreviewManager implements BlockPreviewHost, Disposable {
  readonly registry = new RendererRegistry();
  private readonly previews = new Set<BlockPreview>();
  private readonly providers = new Map<string, PreviewHostProvider>();
  private readonly refreshTimers = new Map<BlockPreview, NodeJS.Timeout>();
  private readonly subscriptions: Disposable[] = [];
  private activePreview: BlockPreview | undefined;
  private contextSequence = 0;
  private contextTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly context: ExtensionContext,
    readonly client: BlockModelClient,
  ) {
    this.subscriptions.push(
      this.registry,
      commands.registerCommand("blockml.preview.open", (uri?: Uri) =>
        this.open(uri, ViewColumn.Active),
      ),
      commands.registerCommand("blockml.preview.openToSide", (uri?: Uri) =>
        this.open(uri, ViewColumn.Beside),
      ),
      commands.registerCommand("blockml.preview.showSource", () => this.showSource()),
      commands.registerCommand("blockml.preview.refresh", () => this.activePreview?.refresh()),
      commands.registerCommand("blockml.preview.selectRenderer", () => this.selectRenderer()),
      commands.registerCommand("blockml.preview.runAction", (actionId?: unknown) =>
        this.runAction(actionId),
      ),
      window.registerWebviewPanelSerializer(PREVIEW_VIEW_TYPE, {
        deserializeWebviewPanel: (panel, state: PreviewPanelState | undefined) =>
          this.restore(panel, state),
      }),
      window.onDidChangeActiveTextEditor(() => this.scheduleContextUpdate(0)),
      workspace.onDidChangeTextDocument((event) => this.onDocumentChanged(event.document)),
      client.onDidChangeModel(() => {
        this.previews.forEach((preview) => void preview.refresh());
        this.scheduleContextUpdate(0);
      }),
      this.registry.onDidChange(() => {
        this.scheduleContextUpdate(0);
        this.updateActionsContext();
      }),
    );
    this.scheduleContextUpdate(0);
    void client.isAvailable().then(() => this.scheduleContextUpdate(0));
  }

  get extensionUri(): Uri {
    return this.context.extensionUri;
  }

  api(): BlockmlExtensionApi {
    return {
      apiVersion: API_VERSION,
      getBlockInfo: (uri) => this.client.blockInfo(uri),
      getBlockModel: (uri, options) => this.client.blockModel(uri, options),
      findTypes: (params) => this.client.findTypes(params),
      registerPreviewProvider: (rendererId, provider) => {
        this.providers.set(rendererId, provider);
        this.previews.forEach((preview) => {
          if (preview.rendererId === rendererId) {
            void preview.refresh();
          }
        });
        return new Disposable(() => {
          if (this.providers.get(rendererId) === provider) {
            this.providers.delete(rendererId);
          }
        });
      },
      refreshPreviews: async (uri) => {
        const targets = [...this.previews].filter(
          (preview) => !uri || preview.uri.toString() === uri.toString(),
        );
        await Promise.all(targets.map((preview) => preview.refresh()));
      },
    };
  }

  async saveFile(preview: BlockPreview, options: unknown): Promise<Uri | undefined> {
    if (!isSaveFileOptions(options)) {
      throw new Error("saveFile needs suggestedName and data (bytes or text).");
    }
    const target = await window.showSaveDialog({
      defaultUri: Uri.joinPath(preview.uri, "..", path.basename(options.suggestedName)),
      filters: options.filters,
    });
    if (!target) {
      return undefined;
    }
    try {
      await workspace.fs.writeFile(target, toBytes(options.data));
    } catch (error) {
      void window.showErrorMessage(`Could not save ${target.fsPath}: ${String(error)}`);
      throw error;
    }
    return target;
  }

  providerFor(rendererId: string): PreviewHostProvider | undefined {
    return this.providers.get(rendererId);
  }

  isStale(model: BlockModel): boolean {
    if (model.version === null) {
      return false;
    }
    const document = workspace.textDocuments.find(
      (candidate) => candidate.uri.toString() === Uri.parse(model.uri).toString(),
    );
    return document !== undefined && document.version !== model.version;
  }

  revealSource(preview: BlockPreview, location: unknown): void {
    if (!isSourceLocation(location)) {
      void this.showDocument(preview.uri);
      return;
    }
    const target =
      location.file && path.isAbsolute(location.file) ? Uri.file(location.file) : preview.uri;
    const start = Math.max(0, location.line - 1);
    const column = Math.max(0, location.column - 1);
    void this.showDocument(target, new Range(start, column, start, column));
  }

  private async open(resource: Uri | undefined, column: ViewColumn): Promise<void> {
    const uri = resource ?? window.activeTextEditor?.document.uri ?? this.activePreview?.uri;
    if (!uri) {
      void window.showInformationMessage("Open a BML file to show its preview.");
      return;
    }
    const existing = [...this.previews].find(
      (preview) => preview.uri.toString() === uri.toString(),
    );
    if (existing) {
      existing.panel.reveal(column === ViewColumn.Beside ? undefined : column);
      return;
    }
    const renderer = await this.bestRenderer(uri);
    if (!renderer) {
      return;
    }
    const panel = window.createWebviewPanel(
      PREVIEW_VIEW_TYPE,
      path.basename(uri.fsPath),
      { viewColumn: column, preserveFocus: column === ViewColumn.Beside },
      { enableScripts: true },
    );
    this.track(new BlockPreview(panel, uri, renderer, this));
  }

  private async restore(panel: WebviewPanel, state: PreviewPanelState | undefined): Promise<void> {
    const uri = state?.uri ? Uri.parse(state.uri) : undefined;
    const renderer = uri
      ? ((state?.rendererId && this.registry.get(state.rendererId)) ||
        (await this.bestRenderer(uri, false)))
      : undefined;
    if (!uri || !renderer) {
      panel.dispose();
      return;
    }
    this.track(new BlockPreview(panel, uri, renderer, this));
  }

  private track(preview: BlockPreview): void {
    this.previews.add(preview);
    if (preview.panel.active) {
      this.setActivePreview(preview);
    }
    preview.panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) {
        this.setActivePreview(preview);
      } else if (this.activePreview === preview) {
        this.setActivePreview(undefined);
      }
    });
    preview.onDidDispose(() => {
      this.previews.delete(preview);
      clearTimeout(this.refreshTimers.get(preview));
      this.refreshTimers.delete(preview);
      if (this.activePreview === preview) {
        this.setActivePreview(undefined);
      }
    });
  }

  private setActivePreview(preview: BlockPreview | undefined): void {
    this.activePreview = preview;
    this.updateActionsContext();
  }

  private actionsOf(preview: BlockPreview | undefined) {
    return (preview && this.registry.get(preview.rendererId)?.actions) || [];
  }

  private updateActionsContext(): void {
    const hasActions = this.actionsOf(this.activePreview).length > 0;
    void commands.executeCommand("setContext", ACTIONS_CONTEXT_KEY, hasActions);
  }

  private async runAction(actionId: unknown): Promise<void> {
    const preview = this.activePreview;
    const actions = this.actionsOf(preview);
    if (!preview || actions.length === 0) {
      void window.showInformationMessage("The active preview has no actions.");
      return;
    }
    // Menu invocations pass the panel identifier as the first argument.
    let action =
      actions.find((candidate) => candidate.id === actionId) ??
      (actions.length === 1 ? actions[0] : undefined);
    if (!action) {
      const picked = await window.showQuickPick(
        actions.map((candidate) => ({
          label: candidate.icon ? `${candidate.icon} ${candidate.title}` : candidate.title,
          action: candidate,
        })),
        { placeHolder: "Run a preview action" },
      );
      action = picked?.action;
    }
    if (!action) {
      return;
    }
    try {
      await preview.runAction(action.id);
    } catch (error) {
      void window.showErrorMessage(`${action.title} failed: ${String(error)}`);
    }
  }

  private async bestRenderer(uri: Uri, report = true): Promise<RegisteredRenderer | undefined> {
    if (!(await this.client.isAvailable())) {
      if (report) {
        void window.showWarningMessage(
          "The BlockML preview needs the BlockML language server (setting blockml.bml.enableLanguageServer).",
        );
      }
      return undefined;
    }
    const info = await this.client.blockInfo(uri);
    const [best] = this.registry.match(info);
    if (!best && report) {
      const subject = info?.fqn ?? path.basename(uri.fsPath);
      void window.showInformationMessage(`No preview renderer supports ${subject}.`);
    }
    return best?.renderer;
  }

  private async selectRenderer(): Promise<void> {
    const preview = this.activePreview;
    if (!preview) {
      return;
    }
    const matches = this.registry.match(await this.client.blockInfo(preview.uri));
    const picked = await window.showQuickPick(
      matches.map(({ renderer }) => ({
        label: renderer.displayName,
        description: renderer.id === preview.rendererId ? "current" : renderer.extension.id,
        detail: renderer.baseTypes.join(", "),
        renderer,
      })),
      { placeHolder: "Select a preview renderer" },
    );
    if (picked) {
      preview.setRenderer(picked.renderer);
      this.updateActionsContext();
    }
  }

  private async showSource(): Promise<void> {
    if (this.activePreview) {
      await this.showDocument(this.activePreview.uri);
    }
  }

  private async showDocument(uri: Uri, selection?: Range): Promise<void> {
    const visible = window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === uri.toString(),
    );
    await window.showTextDocument(uri, {
      viewColumn: visible?.viewColumn ?? ViewColumn.One,
      selection,
    });
  }

  private onDocumentChanged(document: TextDocument): void {
    if (!isBml(document)) {
      return;
    }
    for (const preview of this.previews) {
      if (preview.uri.toString() === document.uri.toString()) {
        clearTimeout(this.refreshTimers.get(preview));
        this.refreshTimers.set(
          preview,
          setTimeout(() => {
            this.refreshTimers.delete(preview);
            void preview.refresh();
          }, updateDelay()),
        );
      }
    }
    if (document === window.activeTextEditor?.document) {
      this.scheduleContextUpdate(updateDelay());
    }
  }

  private scheduleContextUpdate(delay: number): void {
    clearTimeout(this.contextTimer);
    this.contextTimer = setTimeout(() => void this.updateContext(), delay);
  }

  private async updateContext(): Promise<void> {
    const sequence = ++this.contextSequence;
    const document = window.activeTextEditor?.document;
    let available = false;
    if (isBml(document)) {
      const info = await this.client.blockInfo(document.uri);
      available = this.registry.match(info).length > 0;
    }
    if (sequence === this.contextSequence) {
      await commands.executeCommand("setContext", AVAILABLE_CONTEXT_KEY, available);
    }
  }

  dispose(): void {
    clearTimeout(this.contextTimer);
    this.refreshTimers.forEach((timer) => clearTimeout(timer));
    [...this.previews].forEach((preview) => preview.dispose());
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }
}
