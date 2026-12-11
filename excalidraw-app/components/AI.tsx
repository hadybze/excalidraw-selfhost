import { useOnExcalidrawStateChange } from "@excalidraw/excalidraw";

import { cacheMermaidChunks } from "../data/cacheMermaidChunks";

// Self-host: the AI features (text-to-diagram, diagram-to-code) are off, as
// they call excalidraw.com's AI backend. Mermaid-to-Excalidraw runs in the
// browser and stays; this keeps its chunks cached for offline use.
export const MermaidChunkCache = () => {
  useOnExcalidrawStateChange(
    (appState) => appState.openDialog?.name === "ttd",
    (isTTDDialogOpen) => {
      if (isTTDDialogOpen) {
        cacheMermaidChunks();
      }
    },
  );

  return null;
};
