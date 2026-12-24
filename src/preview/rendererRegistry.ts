import {
  EventEmitter,
  Uri,
  extensions,
  workspace,
  type Disposable,
  type Extension,
} from "vscode";
import type { BlockInfo, PreviewActionManifest, PreviewRendererManifest } from "../api";

export const EXTENSION_POINT = "blockmlPreviews";
export const GENERIC_RENDERER_ID = "blockml.generic";

export interface RegisteredRenderer extends PreviewRendererManifest {
  extension: Extension<unknown>;
}

export interface RendererMatch {
  renderer: RegisteredRenderer;
  /** Lower is more specific: 0 = the Block itself, then base types, then contracts. */
  rank: number;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isAction(value: unknown): value is PreviewActionManifest {
  const action = value as Partial<PreviewActionManifest> | undefined;
  return (
    typeof action?.id === "string" &&
    typeof action.title === "string" &&
    (action.icon === undefined || typeof action.icon === "string")
  );
}

function isManifest(value: unknown): value is PreviewRendererManifest {
  const entry = value as Partial<PreviewRendererManifest> | undefined;
  return (
    typeof entry?.id === "string" &&
    typeof entry.displayName === "string" &&
    typeof entry.script === "string" &&
    (entry.style === undefined || typeof entry.style === "string") &&
    isStringArray(entry.baseTypes) &&
    (entry.excludeTypes === undefined || isStringArray(entry.excludeTypes)) &&
    (entry.actions === undefined ||
      (Array.isArray(entry.actions) &&
        entry.actions.every(isAction) &&
        new Set(entry.actions.map((action) => action.id)).size === entry.actions.length))
  );
}

function readRenderers(): RegisteredRenderer[] {
  const renderers: RegisteredRenderer[] = [];
  const seen = new Set<string>();
  for (const extension of extensions.all) {
    const entries: unknown = extension.packageJSON?.contributes?.[EXTENSION_POINT];
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if (!isManifest(entry)) {
        console.warn(`BlockML: ignoring invalid ${EXTENSION_POINT} entry in ${extension.id}`);
        continue;
      }
      if (seen.has(entry.id)) {
        console.warn(`BlockML: duplicate preview renderer id ${entry.id} in ${extension.id}`);
        continue;
      }
      seen.add(entry.id);
      renderers.push({ ...entry, extension });
    }
  }
  return renderers;
}

/** Renderers declared under contributes.blockmlPreviews by all installed extensions. */
export class RendererRegistry implements Disposable {
  private renderers = readRenderers();
  private readonly changed = new EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: Disposable[];

  constructor() {
    this.subscriptions = [
      extensions.onDidChange(() => {
        this.renderers = readRenderers();
        this.changed.fire();
      }),
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("blockml.preview.enableGenericPreview")) {
          this.changed.fire();
        }
      }),
    ];
  }

  get(id: string): RegisteredRenderer | undefined {
    return this.renderers.find((renderer) => renderer.id === id);
  }

  /** Matching renderers, most specific first. */
  match(info: BlockInfo | undefined): RendererMatch[] {
    if (!info?.fqn || info.status === "notABlock") {
      return [];
    }
    const genericEnabled = workspace
      .getConfiguration("blockml.preview")
      .get<boolean>("enableGenericPreview", true);
    const candidates = [info.fqn, ...info.baseTypeChain, ...info.contracts];
    const matches: RendererMatch[] = [];
    for (const renderer of this.renderers) {
      if (renderer.id === GENERIC_RENDERER_ID && !genericEnabled) {
        continue;
      }
      if (renderer.excludeTypes?.some((type) => candidates.includes(type))) {
        continue;
      }
      const ranks = renderer.baseTypes
        .map((type) => candidates.indexOf(type))
        .filter((rank) => rank >= 0);
      if (ranks.length > 0) {
        matches.push({ renderer, rank: Math.min(...ranks) });
      }
    }
    return matches.sort((a, b) => a.rank - b.rank);
  }

  resourceUri(renderer: RegisteredRenderer, relativePath: string): Uri {
    return Uri.joinPath(renderer.extension.extensionUri, relativePath);
  }

  dispose(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose());
    this.changed.dispose();
  }
}
