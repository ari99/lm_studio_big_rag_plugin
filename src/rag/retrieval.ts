import * as path from "path";
import { minimatch } from "minimatch";
import { type LMStudioClient } from "@lmstudio/sdk";
import { resolveEmbeddingModelId } from "../config";
import { VectorStore, type SearchResult } from "../vectorstore/vectorStore";
import {
  checkEmbeddingModelForRetrieval,
  deleteEmbeddingIndexManifest,
} from "../utils/embeddingIndexManifest";

let cachedVectorStore: VectorStore | null = null;
let lastVectorStoreDir = "";
let vectorStoreOpenMutex: Promise<void> = Promise.resolve();

function throwIfAborted(abortSignal: AbortSignal | undefined): void {
  if (abortSignal?.aborted) {
    throw abortSignal.reason ?? new DOMException("Aborted", "AbortError");
  }
}

export function getCachedVectorStore(): VectorStore | null {
  return cachedVectorStore;
}

/**
 * Open or reuse the in-memory vector store for the given directory.
 */
export async function ensureVectorStore(vectorStoreDir: string): Promise<VectorStore> {
  const resolvedDir = path.resolve(vectorStoreDir);

  let openedStore: VectorStore | null = null;
  const openWork = vectorStoreOpenMutex
    .catch((): void => undefined)
    .then(async (): Promise<void> => {
      if (cachedVectorStore && lastVectorStoreDir === resolvedDir) {
        openedStore = cachedVectorStore;
        return;
      }
      if (cachedVectorStore !== null && lastVectorStoreDir !== resolvedDir) {
        await cachedVectorStore.close();
        cachedVectorStore = null;
        lastVectorStoreDir = "";
      }
      const nextStore = new VectorStore(resolvedDir);
      try {
        await nextStore.initialize();
        const statsAfterInit = await nextStore.getStats();
        if (statsAfterInit.totalChunks === 0) {
          await deleteEmbeddingIndexManifest(resolvedDir);
        }
      } catch (error: unknown) {
        try {
          await nextStore.close();
        } catch {
          // Ignore close errors after a failed open.
        }
        throw error;
      }
      cachedVectorStore = nextStore;
      lastVectorStoreDir = resolvedDir;
      console.info(`[BigRAG] Vector store ready (path=${resolvedDir}). Waiting for queries...`);
      openedStore = cachedVectorStore;
    });
  vectorStoreOpenMutex = openWork.then(
    (): void => undefined,
    (): void => undefined,
  );
  await openWork;

  if (openedStore === null) {
    throw new Error(`Failed to open vector store at ${resolvedDir}`);
  }
  return openedStore;
}

export function summarizeText(text: string, maxLines: number = 3, maxChars: number = 400): string {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const clippedLines = lines.slice(0, maxLines);
  let clipped = clippedLines.join("\n");
  if (clipped.length > maxChars) {
    clipped = clipped.slice(0, maxChars);
  }
  const needsEllipsis =
    lines.length > maxLines ||
    text.length > clipped.length ||
    (clipped.length === maxChars && text.length > maxChars);
  return needsEllipsis ? `${clipped.trimEnd()}…` : clipped;
}

export interface RetrievedPassage {
  text: string;
  score: number;
  filePath: string;
  fileName: string;
  chunkIndex: number;
  shardName: string;
  metadata: Record<string, unknown>;
}

export interface RagContextBlocks {
  full: string;
  preview: string;
}

export function formatRagContext(passages: RetrievedPassage[]): RagContextBlocks {
  let ragContextFull = "";
  let ragContextPreview = "";
  const prefix = "The following citations were found in indexed documents:\n\n";
  ragContextFull += prefix;
  ragContextPreview += prefix;

  let citationNumber = 1;
  for (const passage of passages) {
    const fileName = passage.filePath;
    const ocrLabel = passage.metadata.OCR === true ? ", OCR" : "";
    const citationLabel =
      `Citation ${citationNumber} (from ${fileName}${ocrLabel}, score: ${passage.score.toFixed(3)}): `;
    ragContextFull += `\n${citationLabel}"${passage.text}"\n\n`;
    ragContextPreview += `\n${citationLabel}"${summarizeText(passage.text)}"\n\n`;
    citationNumber++;
  }

  return {
    full: ragContextFull.trimEnd(),
    preview: ragContextPreview.trimEnd(),
  };
}

function mapSearchResults(results: SearchResult[]): RetrievedPassage[] {
  return results.map((result) => ({
    text: result.text,
    score: result.score,
    filePath: result.filePath,
    fileName: result.fileName,
    chunkIndex: result.chunkIndex,
    shardName: result.shardName,
    metadata: result.metadata,
  }));
}

const PATH_PATTERN_OPTS = {
  dot: true,
  matchBase: true,
  windowsPathsNoEscape: true,
} as const;

function parsePathPatterns(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(/[,;\n]/).map((p) => p.trim()).filter((p) => p.length > 0);
}

/** Glob filter over chunk filePath metadata; patterns are comma/semicolon/newline separated. */
function compilePathFilter(
  includePattern: string | undefined,
  excludePattern: string | undefined,
): ((filePath: string) => boolean) | undefined {
  const includes = parsePathPatterns(includePattern);
  const excludes = parsePathPatterns(excludePattern);
  if (includes.length === 0 && excludes.length === 0) return undefined;

  const matchesAny = (posixPath: string, patterns: string[]): boolean =>
    patterns.some((p) => minimatch(posixPath, p.replace(/\\/g, "/"), PATH_PATTERN_OPTS));

  return (filePath: string): boolean => {
    const posixPath = filePath.split(path.sep).join("/");
    if (matchesAny(posixPath, excludes)) return false;
    if (includes.length > 0) return matchesAny(posixPath, includes);
    return true;
  };
}

export interface RetrievePassagesParams {
  client: LMStudioClient;
  vectorStoreDir: string;
  embeddingModelId: string;
  query: string;
  retrievalLimit: number;
  retrievalThreshold: number;
  abortSignal?: AbortSignal;
  includePathPattern?: string;
  excludePathPattern?: string;
}

export type RetrievePassagesResult =
  | { ok: true; passages: RetrievedPassage[] }
  | {
      ok: false;
      reason: "empty-index" | "embedding-mismatch";
      message: string;
      logMessage?: string;
    };

export async function retrievePassages(
  params: RetrievePassagesParams,
): Promise<RetrievePassagesResult> {
  const {
    client,
    vectorStoreDir,
    embeddingModelId,
    query,
    retrievalLimit,
    retrievalThreshold,
    abortSignal,
    includePathPattern,
    excludePathPattern,
  } = params;

  const resolvedModelId = resolveEmbeddingModelId(embeddingModelId);
  const resolvedStoreDir = path.resolve(vectorStoreDir);
  throwIfAborted(abortSignal);

  const pathFilter = compilePathFilter(includePathPattern, excludePathPattern);

  const store = await ensureVectorStore(resolvedStoreDir);
  const stats = await store.getStats();

  if (stats.totalChunks === 0) {
    await deleteEmbeddingIndexManifest(resolvedStoreDir);
    return {
      ok: false,
      reason: "empty-index",
      message: "The document index is empty (no chunks stored yet).",
    };
  }

  const embeddingModel = await client.embedding.model(resolvedModelId, {
    signal: abortSignal,
  });

  throwIfAborted(abortSignal);

  const compatibility = await checkEmbeddingModelForRetrieval({
    vectorStoreDir: resolvedStoreDir,
    resolvedModelId,
    totalChunks: stats.totalChunks,
    embeddingModel,
  });

  if (!compatibility.ok) {
    return {
      ok: false,
      reason: "embedding-mismatch",
      message: compatibility.userMessage,
      logMessage: compatibility.logMessage,
    };
  }

  const queryPreview = query.length > 160 ? `${query.slice(0, 160)}...` : query;
  console.info(
    `[BigRAG] Executing vector search for "${queryPreview}" (limit=${retrievalLimit}, threshold=${retrievalThreshold})`,
  );

  const queryEmbeddingResult = await embeddingModel.embed(query);
  throwIfAborted(abortSignal);

  const results = await store.search(
    queryEmbeddingResult.embedding,
    retrievalLimit,
    retrievalThreshold,
    pathFilter,
  );

  if (results.length > 0) {
    const topHit = results[0];
    console.info(
      `[BigRAG] Vector search returned ${results.length} results. Top hit: file=${topHit.fileName} score=${topHit.score.toFixed(3)}`,
    );
  } else {
    console.warn("[BigRAG] Vector search returned 0 results.");
  }

  return { ok: true, passages: mapSearchResults(results) };
}

export interface IndexStatusParams {
  documentsDirs: string[];
  vectorStoreDirectory: string;
  embeddingModelId: string;
}

export interface IndexStatusResult {
  documentsDirs: string[];
  vectorStoreDirectory: string;
  embeddingModelId: string;
  totalChunks: number;
  uniqueFiles: number;
}

export async function getIndexStatus(
  params: IndexStatusParams,
): Promise<IndexStatusResult | { error: string }> {
  const { documentsDirs, vectorStoreDirectory, embeddingModelId } = params;

  if (!vectorStoreDirectory.trim()) {
    return { error: "Vector store directory is not configured." };
  }

  const store = await ensureVectorStore(vectorStoreDirectory);
  const stats = await store.getStats();

  return {
    documentsDirs,
    vectorStoreDirectory,
    embeddingModelId: resolveEmbeddingModelId(embeddingModelId),
    totalChunks: stats.totalChunks,
    uniqueFiles: stats.uniqueFiles,
  };
}
