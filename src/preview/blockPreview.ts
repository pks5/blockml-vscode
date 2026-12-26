import * as path from "node:path";
import { randomBytes } from "node:crypto";
import {
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  Uri,
  type WebviewPanel,
} from "vscode";
import type { BlockModel, PreviewHandle, PreviewHostProvider } from "../api";
import type { BlockModelClient } from "./blockModelClient";
import type { RegisteredRenderer, RendererRegistry } from "./rendererRegistry";

export const PREVIEW_VIEW_TYPE = "blockml.preview";

/** Persisted by the webview via setState so previews survive a reload. */
export interface PreviewPanelState {
  uri?: string;
  rendererId?: string;
}

export interface BlockPreviewHost {
  readonly extensionUri: Uri;
  readonly client: BlockModelClient;
  readonly registry: RendererRegistry;
  providerFor(rendererId: string): PreviewHostProvider | undefined;
  isStale(model: BlockModel): boolean;
  revealSource(preview: BlockPreview, location: unknown): void;
  saveFile(preview: BlockPreview, options: unknown): Promise<Uri | undefined>;
}

type WebviewMessage =
  | { type: "ready" }
  | { type: "revealSource"; location?: unknown }
  | { type: "rendererMessage"; message: unknown }
  | { type: "saveFile"; requestId: number; options: unknown };

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function resourceRootsKey(roots: readonly Uri[]): string {
  return roots.map((root) => root.toString()).join("\n");
}

/** One preview webview bound to one BML file and one renderer. */
export class BlockPreview implements PreviewHandle, Disposable {
  private readonly disposed = new EventEmitter<void>();
  readonly onDidDispose = this.disposed.event;
  private readonly subscriptions: Disposable[] = [];
  private refreshSource: CancellationTokenSource | undefined;
  private refreshSequence = 0;
  private isDisposed = false;
  private resourceRootsKey = "";

  constructor(
    readonly panel: WebviewPanel,
    readonly uri: Uri,
    private renderer: RegisteredRenderer,
    private readonly host: BlockPreviewHost,
  ) {
    this.subscriptions.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage((message: WebviewMessage) =>
        this.onMessage(message),
      ),
    );
    this.render();
  }

  get rendererId(): string {
    return this.renderer.id;
  }

  setRenderer(renderer: RegisteredRenderer): void {
    if (renderer.id === this.renderer.id) {
      return;
    }
    this.renderer = renderer;
    this.render();
  }

  postMessage(message: unknown): Thenable<boolean> {
    return this.panel.webview.postMessage({ type: "rendererMessage", message });
  }

  asWebviewUri(uri: Uri): Uri {
    return this.panel.webview.asWebviewUri(uri);
  }

  async refresh(): Promise<void> {
    this.refreshSource?.cancel();
    const source = new CancellationTokenSource();
    this.refreshSource = source;
    const sequence = ++this.refreshSequence;

    const model = await this.host.client.blockModel(this.uri);
    if (this.isDisposed || sequence !== this.refreshSequence) {
      return;
    }
    if (!model) {
      void this.panel.webview.postMessage({
        type: "unavailable",
        message: "The BlockML language server did not return a model for this file.",
      });
      return;
    }
    if (this.host.isStale(model)) {
      return;
    }

    let prepared: unknown;
    const provider = await this.resolveProvider();
    if (this.isDisposed || source.token.isCancellationRequested) {
      return;
    }
    if (resourceRootsKey(this.resourceRoots()) !== this.resourceRootsKey) {
      // The rebuilt page sends ready and refreshes again.
      this.render();
      return;
    }
    if (provider?.prepare && model.document) {
      try {
        prepared = await provider.prepare(model, source.token, this);
      } catch (error) {
        void this.panel.webview.postMessage({
          type: "unavailable",
          message: `${this.renderer.displayName} failed to prepare the preview: ${String(error)}`,
        });
        return;
      }
    }
    if (this.isDisposed || source.token.isCancellationRequested) {
      return;
    }
    void this.panel.webview.postMessage({ type: "update", data: { ...model, prepared } });
  }

  /** Delivers a declared action to the webview renderer and to the host provider. */
  async runAction(actionId: string): Promise<void> {
    const provider = await this.resolveProvider();
    if (this.isDisposed) {
      return;
    }
    void this.panel.webview.postMessage({ type: "action", actionId });
    await provider?.onDidRunAction?.(actionId, this);
  }

  private async resolveProvider(): Promise<PreviewHostProvider | undefined> {
    const extension = this.renderer.extension;
    if (!extension.isActive) {
      try {
        await extension.activate();
      } catch (error) {
        console.error(`BlockML: failed to activate ${extension.id}`, error);
      }
    }
    return this.host.providerFor(this.renderer.id);
  }

  private onMessage(message: WebviewMessage): void {
    switch (message.type) {
      case "ready":
        void this.refresh();
        break;
      case "revealSource":
        this.host.revealSource(this, message.location);
        break;
      case "rendererMessage":
        this.host.providerFor(this.renderer.id)?.onDidReceiveMessage?.(message.message, this);
        break;
      case "saveFile":
        void this.saveFile(message.requestId, message.options);
        break;
    }
  }

  private async saveFile(requestId: number, options: unknown): Promise<void> {
    let uri: string | undefined;
    let error: string | undefined;
    try {
      uri = (await this.host.saveFile(this, options))?.toString();
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
    }
    if (!this.isDisposed) {
      void this.panel.webview.postMessage({ type: "saveFileResult", requestId, uri, error });
    }
  }

  private mediaRoot(): Uri {
    return Uri.joinPath(this.host.extensionUri, "media", "preview");
  }

  /** BlockML preview media, the renderer extension, and the roots its provider adds. */
  private resourceRoots(): Uri[] {
    let added: readonly Uri[] = [];
    try {
      added = this.host.providerFor(this.renderer.id)?.localResourceRoots?.() ?? [];
    } catch (error) {
      console.error(`BlockML: localResourceRoots of ${this.renderer.id} failed`, error);
    }
    return [this.mediaRoot(), this.renderer.extension.extensionUri, ...added];
  }

  private render(): void {
    const { panel, renderer } = this;
    const mediaRoot = this.mediaRoot();
    const localResourceRoots = this.resourceRoots();
    this.resourceRootsKey = resourceRootsKey(localResourceRoots);
    panel.title = `${renderer.displayName}: ${path.basename(this.uri.fsPath)}`;
    panel.iconPath = Uri.joinPath(this.host.extensionUri, "icons", "blockml.svg");
    panel.webview.options = { enableScripts: true, localResourceRoots };

    const webview = panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const asset = (uri: Uri) => escapeAttribute(webview.asWebviewUri(uri).toString());
    const hostScript = asset(Uri.joinPath(mediaRoot, "host.js"));
    const hostStyle = asset(Uri.joinPath(mediaRoot, "host.css"));
    const rendererScript = asset(this.host.registry.resourceUri(renderer, renderer.script));
    const rendererStyle = renderer.style
      ? `<link rel="stylesheet" href="${asset(this.host.registry.resourceUri(renderer, renderer.style))}">`
      : "";
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `media-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}' ${webview.cspSource} 'wasm-unsafe-eval' blob:`,
      `worker-src ${webview.cspSource} blob:`,
      `connect-src ${webview.cspSource}`,
    ].join("; ");

    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${hostStyle}">
  ${rendererStyle}
</head>
<body data-uri="${escapeAttribute(this.uri.toString())}" data-renderer-id="${escapeAttribute(renderer.id)}">
  <div id="blockml-preview-banner" hidden></div>
  <div id="blockml-preview-root"></div>
  <script nonce="${nonce}" src="${hostScript}"></script>
  <script nonce="${nonce}" src="${rendererScript}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    this.refreshSource?.cancel();
    this.disposed.fire();
    this.disposed.dispose();
    this.subscriptions.forEach((subscription) => subscription.dispose());
    this.panel.dispose();
  }
}
