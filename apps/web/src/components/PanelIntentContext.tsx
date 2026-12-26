import { createContext, useContext } from 'react';

export type InspectorTab = 'live' | 'files' | 'agents' | 'context';

export interface PanelIntent {
  openPanel(tab: InspectorTab): void;
  openFile(input: { path: string; line?: number | undefined }): void;
  openArtifact(artifactId: string): void;
}

export const PanelIntentContext = createContext<PanelIntent | null>(null);

export function usePanelIntent(): PanelIntent | null {
  return useContext(PanelIntentContext);
}
