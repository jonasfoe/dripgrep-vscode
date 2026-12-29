import type { DataFormat, SearchEvent } from "./shared/types";

export const DATA_SEARCH_SOURCE_PROTOCOL_VERSION = 1 as const;

export interface SearchSourceRegistration {
  extensionId: string;
  label: string;
  addCommand?: string;
  manageCommand?: string;
}

export interface DbSourceConnectionInfo {
  id: string;
  uri: string;
  name: string;
  detail: string;
  format: DataFormat;
  defaultEnabled: boolean;
}

export interface DbProviderStatus {
  installed: boolean;
  extensionId?: string;
  label?: string;
  addCommand?: string;
  manageCommand?: string;
  connections: DbSourceConnectionInfo[];
}

export interface DataSearchSourceQuery {
  mode: "pattern" | "where";
  pattern: string;
  whereColumn?: string;
  whereValue?: string;
  matchCase: boolean;
  matchWholeWord?: boolean;
  useRegex: boolean;
  scope: "all" | "schema" | "values" | "metadata";
  columns: string[];
  maxMatchesPerSource: number;
  connectionIds: string[];
}

export interface DataSearchSourceApiV1 {
  readonly version: 1;
  onDidChangeConnections(listener: () => void): { dispose(): void };
  listConnections(): Promise<DbSourceConnectionInfo[]>;
  search(
    query: DataSearchSourceQuery,
    emit: (events: SearchEvent[]) => void,
    token: {
      isCancellationRequested: boolean;
      onCancellationRequested: (cb: () => void) => { dispose(): void };
    }
  ): Promise<void>;
}

/**
 * Inspect installed extensions' `package.json` manifests (without activating them)
 * for `dataSearchSource` v1 declarations.
 */
export function discoverSearchSources(
  extensions: ReadonlyArray<{ id: string; packageJSON?: unknown }>
): SearchSourceRegistration[] {
  const sources: SearchSourceRegistration[] = [];

  for (const ext of extensions) {
    const pkg = ext.packageJSON;
    if (!pkg || typeof pkg !== "object") continue;

    const raw = (pkg as Record<string, unknown>).dataSearchSource;
    if (!raw || typeof raw !== "object") continue;

    const decl = raw as Record<string, unknown>;
    if (decl.version !== DATA_SEARCH_SOURCE_PROTOCOL_VERSION) continue;

    const label =
      typeof decl.label === "string" && decl.label.trim()
        ? decl.label.trim()
        : ext.id;
    const addCommand =
      typeof decl.addCommand === "string" && decl.addCommand.trim()
        ? decl.addCommand.trim()
        : undefined;
    const manageCommand =
      typeof decl.manageCommand === "string" && decl.manageCommand.trim()
        ? decl.manageCommand.trim()
        : undefined;

    sources.push({
      extensionId: ext.id,
      label,
      addCommand,
      manageCommand,
    });
  }

  return sources;
}
