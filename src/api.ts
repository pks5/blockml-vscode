import type { CancellationToken, Disposable, Uri } from "vscode";
import type {
  BomDocument,
  MemberDefinition,
  SourceLocation,
} from "@blockml/bom" with { "resolution-mode": "import" };

export const API_VERSION = 1;

export type BlockStatus = "ok" | "parseError" | "notABlock";

/** Result of the blockml/blockInfo language server request. */
export interface BlockInfo {
  uri: string;
  version: number | null;
  status: BlockStatus;
  fqn?: string;
  /** Nearest base type first, without the Block itself. */
  baseTypeChain: string[];
  /** Declared contracts of the Block and its ancestors. */
  contracts: string[];
  abstract: boolean;
  unresolvedBaseTypes?: string[];
}

export interface BlockDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

/** Result of the blockml/blockModel language server request. */
export interface BlockModel {
  uri: string;
  version: number | null;
  status: BlockStatus;
  info: BlockInfo;
  document?: BomDocument;
  effectiveMembers?: MemberDefinition[];
  diagnostics: BlockDiagnostic[];
}

/** One entry of contributes.blockmlPreviews in an extension's package.json. */
export interface PreviewRendererManifest {
  id: string;
  displayName: string;
  baseTypes: string[];
  script: string;
  style?: string;
}

/** Host side of a preview, for messages sent from the webview renderer. */
export interface PreviewHandle {
  readonly uri: Uri;
  readonly rendererId: string;
  postMessage(message: unknown): Thenable<boolean>;
}

/**
 * Optional extension-host part of a renderer. Only needed for work that cannot run in the
 * webview, for example calling native tools.
 */
export interface PreviewHostProvider {
  /** Result is passed to the webview renderer as data.prepared. */
  prepare?(model: BlockModel, token: CancellationToken): unknown | Thenable<unknown>;
  onDidReceiveMessage?(message: unknown, preview: PreviewHandle): void;
}

/** Returned from activate() of the BlockML extension (id blockml.blockml). */
export interface BlockmlExtensionApi {
  readonly apiVersion: number;
  getBlockInfo(uri: Uri): Promise<BlockInfo | undefined>;
  getBlockModel(uri: Uri): Promise<BlockModel | undefined>;
  registerPreviewProvider(rendererId: string, provider: PreviewHostProvider): Disposable;
}

/** Payload handed to the webview renderer's render(). */
export interface PreviewData extends BlockModel {
  prepared?: unknown;
}

/** Webview-side context passed to render(). */
export interface PreviewRenderContext {
  revealSource(location?: SourceLocation): void;
  getState<T = unknown>(): T | undefined;
  setState(state: unknown): void;
  postMessage(message: unknown): void;
  onMessage(handler: (message: unknown) => void): void;
}

/**
 * Webview-side renderer registered with blockml.preview.registerRenderer(id, renderer).
 * Webview code uses PreviewRenderer<HTMLElement>; this package does not depend on the DOM lib.
 */
export interface PreviewRenderer<TElement = unknown> {
  render(
    container: TElement,
    data: PreviewData,
    context: PreviewRenderContext,
  ): void | Promise<void>;
  dispose?(): void;
}
