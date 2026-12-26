import type { CancellationToken, Disposable, Uri } from "vscode";
import type {
  BomDocument,
  MemberDefinition,
  SourceLocation,
} from "@blockml/bom" with { "resolution-mode": "import" };
import type { TypeDescription } from "@blockml/framework" with { "resolution-mode": "import" };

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
  /** Definitions of the types the effective properties use; only with includeTypeDescriptions. */
  typeDescriptions?: Record<string, TypeDescription>;
  unresolvedTypes?: string[];
  typeDescriptionsTruncated?: boolean;
  /** Merged preset values per aggregation; only with includeResolvedPresets. */
  resolvedPresets?: Record<string, ResolvedPreset[]>;
  diagnostics: BlockDiagnostic[];
}

export interface BlockModelOptions {
  /** Also return typeDescriptions (blockModel capability 2). */
  includeTypeDescriptions?: boolean;
  /** Also return resolvedPresets (blockModel capability 3). */
  includeResolvedPresets?: boolean;
}

/** One unresolved preset property, for example an expression. */
export interface UnresolvedPresetProperty {
  property: string;
  reason: string;
}

/** Merged property values of one preset instance, in authored JSON form. */
export interface ResolvedPreset {
  id: string;
  name?: string;
  values: Record<string, unknown>;
  unresolved?: UnresolvedPresetProperty[];
}

/** Result of the blockml/findTypes language server request. */
export interface FindTypesHit {
  fqn: string;
  uri: string;
}

export interface FindTypesParams {
  baseType: string;
  typeArgument?: string;
}

/** Renderer-specific action, offered through the generic Preview Actions button. */
export interface PreviewActionManifest {
  id: string;
  title: string;
  icon?: string;
}

/** One entry of contributes.blockmlPreviews in an extension's package.json. */
export interface PreviewRendererManifest {
  id: string;
  displayName: string;
  baseTypes: string[];
  /** Block FQNs that disable this renderer, matched like baseTypes. */
  excludeTypes?: string[];
  script: string;
  style?: string;
  actions?: PreviewActionManifest[];
}

/** Host side of a preview. */
export interface PreviewHandle {
  readonly uri: Uri;
  readonly rendererId: string;
  postMessage(message: unknown): Thenable<boolean>;
  /** Calls prepare again and sends the result to the webview. */
  refresh(): Promise<void>;
  /** URL of a file in the add-on root or in the provider's localResourceRoots, loadable by the page. */
  asWebviewUri(uri: Uri): Uri;
}

/**
 * Optional extension-host part of a renderer. Only needed for work that cannot run in the
 * webview, for example calling native tools.
 */
export interface PreviewHostProvider {
  /** Result is passed to the webview renderer as data.prepared. */
  prepare?(model: BlockModel, token: CancellationToken, preview: PreviewHandle): unknown | Thenable<unknown>;
  /**
   * Directories outside the add-on root the page may load, for example the add-on's global
   * storage. Read when the page is built and on every refresh; a changed list rebuilds the page.
   */
  localResourceRoots?(): readonly Uri[];
  onDidReceiveMessage?(message: unknown, preview: PreviewHandle): void;
  /** Called when the user runs one of the renderer's declared actions. */
  onDidRunAction?(actionId: string, preview: PreviewHandle): void | Thenable<void>;
}

/** Returned from activate() of the BlockML extension (id blockml.blockml). */
export interface BlockmlExtensionApi {
  readonly apiVersion: number;
  getBlockInfo(uri: Uri): Promise<BlockInfo | undefined>;
  getBlockModel(uri: Uri, options?: BlockModelOptions): Promise<BlockModel | undefined>;
  /** Concrete types whose baseType chain contains baseType (findTypes capability 1). */
  findTypes(params: FindTypesParams): Promise<FindTypesHit[] | undefined>;
  registerPreviewProvider(rendererId: string, provider: PreviewHostProvider): Disposable;
  /** Refreshes the previews of one BML file, or all previews without an argument. */
  refreshPreviews(uri?: Uri): Promise<void>;
}

export interface SaveFileOptions {
  /** File name proposed in the save dialog, placed next to the previewed file. */
  suggestedName: string;
  data: Uint8Array | ArrayBuffer | string;
  /** Dialog filters, for example { "STL": ["stl"] }. */
  filters?: Record<string, string[]>;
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
  /** Called with the action id when the user runs one of the renderer's declared actions. */
  onAction(handler: (actionId: string) => void): void;
  /** Shows a save dialog and writes the data. Resolves to the saved URI, or undefined. */
  saveFile(options: SaveFileOptions): Promise<string | undefined>;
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
