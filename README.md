# BlockML

Language support for **BlockML** (`.bml`) in Visual Studio Code and Cursor.

The extension is built entirely on the BlockML language server (`@blockml/lsp`). There is no XSD / XML schema integration.

## Features

- **`.bml` language** — file type, comments, and bracket matching
- **Syntax highlighting** — position-based roles (framework vs domain vs composition) via semantic tokens, with a TextMate grammar as fallback. Token colors overlay your current theme.
- **Hover** — type and documentation information from the language server
- **Syntax check** — parse and validation errors via the language server (`source: blockml`)
- **Navigation** — go to definition, peek definition, and find references (including Ctrl/Cmd-click)
- **Outline** — document symbols in the Outline view
- **Format** — format document via the language server
- **File icons** — `.bml` icon in the explorer and editor tabs (language icon; works with your current file icon theme)
- **Preview** — *Open Preview* / *Open Preview to the Side* (`Cmd/Ctrl+Shift+V`, `Cmd/Ctrl+K V`) shows a rendered view next to the source, like the Markdown preview. The built-in *Block Overview* works for every Block; add-on extensions can contribute specialised renderers.
- **Init Project** (`blockml.init`): enter a reverse-domain package such as `org.example.bml.project`, choose a folder, and the extension runs `blockml init` of the shipped `@blockml/cli`. The input box explains that this value becomes the namespace of the project's Blocks. Distinct from *MachineBlocks: Initialize Project*.
- **Update Project** (`blockml.update`): choose a folder and the extension runs `blockml update` of the shipped `@blockml/cli`. Distinct from *MachineBlocks: Update Project*.
- **Validate Project** (`blockml.validate`): choose a folder and the extension runs `blockml validate` of the shipped `@blockml/cli`.

## Preview add-ons

Other extensions can render specific Blocks without starting their own language server. An add-on declares `extensionDependencies: ["blockml.blockml"]` and one or more renderers in its `package.json`:

```json
"contributes": {
  "blockmlPreviews": [
    {
      "id": "machineblocks.model",
      "displayName": "MachineBlocks 3D",
      "baseTypes": ["com.machineblocks.bml.core.Block"],
      "excludeTypes": ["com.machineblocks.bml.core.BlockPresets", "com.machineblocks.bml.core.ConfigSet"],
      "script": "./media/preview.js",
      "style": "./media/preview.css",
      "actions": [
        { "id": "downloadStl", "title": "Download STL", "icon": "$(cloud-download)" }
      ]
    },
    {
      "id": "machineblocks.presets",
      "displayName": "MachineBlocks Presets",
      "baseTypes": ["com.machineblocks.bml.core.BlockPresets"],
      "script": "./media/preview.js"
    }
  ]
}
```

The script runs inside the preview webview and registers itself with `blockml.preview.registerRenderer(id, { render(container, data, context) { … } })`. `data` is the resolved Block from the language server. The most specific renderer wins: the Block itself, then the nearest base type, then contracts. `excludeTypes` keeps a renderer away from subtypes that need a different view or none. *Select Preview Renderer* switches between matching renderers. Commands, menus, and refresh are provided by this extension.

One add-on can declare several renderers, one per family of Block types. Each has its own title, actions, and host provider; they may share one script that registers every id.

Declared `actions` appear behind the *Preview Actions* button in the preview's title bar. With one action the button runs it directly; with several it shows a picker. The webview renderer receives actions through `context.onAction(handler)` and can write generated files with `context.saveFile({ suggestedName, data, filters })`, which shows a save dialog next to the BML file.

For work that needs the extension host, `activate()` returns an API with `registerPreviewProvider` (`prepare`, `onDidReceiveMessage`, `onDidRunAction`, `localResourceRoots`) and `refreshPreviews(uri?)`, for example to reload a preview after the add-on has compiled the file. `localResourceRoots()` lets the page load files outside the add-on root, such as an engine installed into the add-on's global storage; `preview.asWebviewUri(uri)` turns such a file into a URL for the page. See `src/api.ts` for the types.

Autocomplete is not implemented yet.

## Language server

The extension starts `@blockml/lsp` as a separate Node process (stdio). It currently provides **hover**, **diagnostics**, **navigation**, **outline**, and **format**. Semantic highlighting uses the same `@blockml/lsp` classifier inside the extension host (not an LSP round-trip). Completion is not available yet.

**Requirements:**

- Open a **workspace folder** (the server uses `workspaceFolders[0]`).
- Optionally configure the project via `bom.config.json` (`srcDir`, `libraries`).

The preview also depends on the language server. Disable the server with the setting `blockml.bml.enableLanguageServer`. Disable semantic highlighting with `blockml.bml.enableSemanticHighlighting`. Trace LSP traffic with `blockml.bml.trace.server`.

## Coming next

- Autocomplete (completion)

## License

Apache-2.0
