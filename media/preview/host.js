// @ts-check
// Webview host for BlockML previews. Provides blockml.preview.registerRenderer to renderer
// scripts and forwards model updates from the extension host.
(function () {
  const API_VERSION = 1;
  // @ts-ignore acquireVsCodeApi is injected by VS Code
  const vscode = acquireVsCodeApi();
  const rendererId = document.body.dataset.rendererId ?? "";
  const root = /** @type {HTMLElement} */ (document.getElementById("blockml-preview-root"));
  const banner = /** @type {HTMLElement} */ (document.getElementById("blockml-preview-banner"));

  /** @type {Map<string, any>} */
  const renderers = new Map();
  /** @type {Array<(message: unknown) => void>} */
  const messageHandlers = [];
  /** @type {Array<(actionId: string) => void>} */
  const actionHandlers = [];
  /** @type {Map<number, { resolve: (uri: string | undefined) => void, reject: (error: Error) => void }>} */
  const saveRequests = new Map();
  let nextSaveRequestId = 1;
  /** @type {any} */
  let pendingData;
  let rendering = Promise.resolve();

  vscode.setState({
    ...(vscode.getState() ?? {}),
    uri: document.body.dataset.uri,
    rendererId,
  });

  const context = {
    /** @param {unknown} [location] */
    revealSource(location) {
      vscode.postMessage({ type: "revealSource", location });
    },
    getState() {
      return (vscode.getState() ?? {}).rendererState;
    },
    /** @param {unknown} state */
    setState(state) {
      vscode.setState({ ...(vscode.getState() ?? {}), rendererState: state });
    },
    /** @param {unknown} message */
    postMessage(message) {
      vscode.postMessage({ type: "rendererMessage", message });
    },
    /** @param {(message: unknown) => void} handler */
    onMessage(handler) {
      messageHandlers.push(handler);
    },
    /** @param {(actionId: string) => void} handler */
    onAction(handler) {
      actionHandlers.push(handler);
    },
    /**
     * @param {{ suggestedName: string, data: Uint8Array | ArrayBuffer | ArrayBufferView | string, filters?: Record<string, string[]> }} options
     * @returns {Promise<string | undefined>}
     */
    saveFile(options) {
      const data = ArrayBuffer.isView(options.data)
        ? new Uint8Array(options.data.buffer, options.data.byteOffset, options.data.byteLength)
        : options.data;
      const requestId = nextSaveRequestId++;
      return new Promise((resolve, reject) => {
        saveRequests.set(requestId, { resolve, reject });
        vscode.postMessage({ type: "saveFile", requestId, options: { ...options, data } });
      });
    },
  };

  /**
   * @param {"info" | "warning" | "error"} kind
   * @param {string} text
   */
  function showBanner(kind, text) {
    banner.className = `blockml-preview-banner ${kind}`;
    banner.textContent = text;
    banner.hidden = false;
  }

  function hideBanner() {
    banner.hidden = true;
    banner.textContent = "";
  }

  /** @param {any} data */
  function render(data) {
    const renderer = renderers.get(rendererId);
    if (!renderer) {
      pendingData = data;
      return;
    }
    rendering = rendering.then(async () => {
      try {
        await renderer.render(root, data, context);
      } catch (error) {
        showBanner("error", `Renderer ${rendererId} failed: ${String(error)}`);
      }
    });
  }

  /** @param {any} data */
  function onUpdate(data) {
    if (data.status === "notABlock") {
      showBanner("info", "This file is not a BlockML Block.");
      return;
    }
    const diagnostics = Array.isArray(data.diagnostics) ? data.diagnostics : [];
    if (diagnostics.length > 0) {
      const first = diagnostics[0];
      const line = (first.range?.start?.line ?? 0) + 1;
      const more = diagnostics.length > 1 ? ` (+${diagnostics.length - 1} more)` : "";
      const kind = data.status === "parseError" ? "error" : "warning";
      showBanner(kind, `Line ${line}: ${first.message}${more}`);
    } else {
      hideBanner();
    }
    if (data.document) {
      render(data);
    }
  }

  // @ts-ignore global namespace for renderer scripts
  const namespace = (window.blockml = window.blockml ?? {});
  namespace.preview = {
    apiVersion: API_VERSION,
    /**
     * @param {string} id
     * @param {{ render: Function, dispose?: Function }} renderer
     */
    registerRenderer(id, renderer) {
      renderers.set(id, renderer);
      if (id === rendererId && pendingData) {
        const data = pendingData;
        pendingData = undefined;
        render(data);
      }
    },
  };

  window.addEventListener("message", (event) => {
    const message = event.data;
    switch (message?.type) {
      case "update":
        onUpdate(message.data);
        break;
      case "unavailable":
        showBanner("warning", message.message);
        break;
      case "rendererMessage":
        messageHandlers.forEach((handler) => handler(message.message));
        break;
      case "action":
        actionHandlers.forEach((handler) => {
          try {
            handler(message.actionId);
          } catch (error) {
            showBanner("error", `Action ${message.actionId} failed: ${String(error)}`);
          }
        });
        break;
      case "saveFileResult": {
        const request = saveRequests.get(message.requestId);
        saveRequests.delete(message.requestId);
        if (message.error) {
          request?.reject(new Error(message.error));
        } else {
          request?.resolve(message.uri);
        }
        break;
      }
    }
  });

  window.addEventListener("unload", () => {
    renderers.get(rendererId)?.dispose?.();
  });

  vscode.postMessage({ type: "ready" });
})();
