import { EventEmitter, type Disposable, type Uri } from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { BlockInfo, BlockModel, BlockModelOptions } from "../api";

const BLOCK_INFO_REQUEST = "blockml/blockInfo";
const BLOCK_MODEL_REQUEST = "blockml/blockModel";
const MODEL_CHANGED_NOTIFICATION = "blockml/modelChanged";

type ExperimentalCapabilities = {
  blockml?: { blockInfo?: number; blockModel?: number };
};

function supportsBlockModel(client: LanguageClient): boolean {
  const experimental = client.initializeResult?.capabilities.experimental as
    | ExperimentalCapabilities
    | undefined;
  return Boolean(experimental?.blockml?.blockInfo && experimental.blockml.blockModel);
}

/** Model access through the shared BlockML language server. */
export class BlockModelClient implements Disposable {
  private readonly modelChanged = new EventEmitter<void>();
  readonly onDidChangeModel = this.modelChanged.event;
  private readonly client: Promise<LanguageClient | undefined>;

  constructor(clientReady: Promise<LanguageClient | undefined>) {
    this.client = clientReady.then(
      (client) => {
        if (!client || !supportsBlockModel(client)) {
          return undefined;
        }
        client.onNotification(MODEL_CHANGED_NOTIFICATION, () => this.modelChanged.fire());
        return client;
      },
      () => undefined,
    );
  }

  async isAvailable(): Promise<boolean> {
    return (await this.client) !== undefined;
  }

  async blockInfo(uri: Uri): Promise<BlockInfo | undefined> {
    return this.request<BlockInfo>(BLOCK_INFO_REQUEST, uri);
  }

  async blockModel(uri: Uri, options: BlockModelOptions = {}): Promise<BlockModel | undefined> {
    return this.request<BlockModel>(BLOCK_MODEL_REQUEST, uri, {
      includeEffectiveMembers: true,
      ...(options.includeTypeDescriptions ? { includeTypeDescriptions: true } : {}),
    });
  }

  private async request<T>(
    method: string,
    uri: Uri,
    extra: Record<string, unknown> = {},
  ): Promise<T | undefined> {
    const client = await this.client;
    if (!client) {
      return undefined;
    }
    try {
      return await client.sendRequest<T>(method, {
        textDocument: { uri: client.code2ProtocolConverter.asUri(uri) },
        ...extra,
      });
    } catch (error) {
      client.error(`${method} failed for ${uri.toString()}`, error, false);
      return undefined;
    }
  }

  dispose(): void {
    this.modelChanged.dispose();
  }
}
