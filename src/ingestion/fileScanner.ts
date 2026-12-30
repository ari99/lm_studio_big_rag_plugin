import * as fs from "fs";
import * as path from "path";
import * as mime from "mime-types";
import {
  listSupportedExtensions,
} from "../utils/supportedExtensions";
import { matchExcludePattern } from "../utils/fileExcludePatterns";
import { buildEffectiveExtensionSet } from "../utils/additionalExtensions";

export interface ScannedFile {
  path: string;
  name: string;
  extension: string;
  mimeType: string | false;
  size: number;
  mtime: Date;
}

export interface ExcludedFileInfo {
  relativePath: string;
  pattern: string;
}

export interface ScanDirectoryOptions {
  excludePatterns?: string[];
  additionalPlainTextExtensions?: ReadonlySet<string>;
  onExcludedFile?: (info: ExcludedFileInfo) => void;
}

export interface ScanDirectoryResult {
  files: ScannedFile[];
  excludedFilePaths: string[];
  successfullyScannedRoots: string[];
  unavailableRoots: string[];
  rootsWithScanErrors: string[];
}

/** Normalize and validate the root directory for scanning (resolves path, strips trailing slashes). */
function normalizeRootDir(rootDir: string): string {
  return path.resolve(rootDir.trim()).replace(/[/\\]+$/, "");
}

function toPosixRelativePath(root: string, fullPath: string): string {
  return path.relative(root, fullPath).split(path.sep).join("/");
}

/** True when `filePath` is the root itself or a descendant of `rootPath`. */
export function isPathInsideRoot(filePath: string, rootPath: string): boolean {
  const relativePath = path.relative(path.resolve(rootPath), path.resolve(filePath));
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

function isUnavailableRootError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM";
}

/**
 * Recursively scan a list of root directories for supported files.
 * Missing roots are skipped with a warning; overlapping files (same resolved
 * absolute path reached from multiple roots) are deduplicated.
 */
export async function scanDirectory(
  rootDirs: string[],
  onProgress?: (current: number, total: number) => void,
  options?: ScanDirectoryOptions,
): Promise<ScannedFile[]> {
  const scanResult = await scanDirectoryDetailed(rootDirs, onProgress, options);
  return scanResult.files;
}

/**
 * Scan document roots and report which roots were fully readable.
 * Callers that prune missing files must ignore unavailable or incomplete roots.
 */
export async function scanDirectoryDetailed(
  rootDirs: string[],
  onProgress?: (current: number, total: number) => void,
  options?: ScanDirectoryOptions,
): Promise<ScanDirectoryResult> {
  const roots = rootDirs
    .map(normalizeRootDir)
    .filter((root) => root !== "");
  const excludePatterns = options?.excludePatterns ?? [];
  const additionalPlainTextExtensions = options?.additionalPlainTextExtensions ?? new Set<string>();
  const onExcludedFile = options?.onExcludedFile;
  const effectiveExtensions = buildEffectiveExtensionSet(additionalPlainTextExtensions);

  const files: ScannedFile[] = [];
  const excludedFilePaths: string[] = [];
  const successfullyScannedRoots: string[] = [];
  const unavailableRoots: string[] = [];
  const rootsWithScanErrors: string[] = [];
  let scannedCount = 0;
  const seenFilePaths = new Set<string>();

  const supportedExtensionsDescription = listSupportedExtensions().join(", ");
  console.log(`[Scanner] Built-in extensions: ${supportedExtensionsDescription}`);
  if (additionalPlainTextExtensions.size > 0) {
    const additionalList = Array.from(additionalPlainTextExtensions.values()).sort().join(", ");
    console.log(`[Scanner] Additional plain-text extensions: ${additionalList}`);
  }
  if (roots.length > 0) {
    console.log(`[Scanner] Scanning ${roots.length} document root(s): ${roots.join(", ")}`);
  }

  async function walk(
    currentDir: string,
    documentRoot: string,
    rootsWithErrors: Set<string>,
  ): Promise<void> {
    try {
      const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          await walk(fullPath, documentRoot, rootsWithErrors);
        } else if (entry.isFile()) {
          scannedCount++;

          const ext = path.extname(entry.name).toLowerCase();

          if (effectiveExtensions.has(ext)) {
            const resolvedFullPath = path.resolve(fullPath);
            if (seenFilePaths.has(resolvedFullPath)) {
              continue;
            }
            const relativePosix = toPosixRelativePath(documentRoot, fullPath);
            const matchedPattern =
              excludePatterns.length > 0 ? matchExcludePattern(relativePosix, excludePatterns) : null;

            if (matchedPattern !== null) {
              excludedFilePaths.push(resolvedFullPath);
              seenFilePaths.add(resolvedFullPath);
              onExcludedFile?.({ relativePath: relativePosix, pattern: matchedPattern });
            } else {
              const stats = await fs.promises.stat(fullPath);
              const mimeType = mime.lookup(fullPath);

              files.push({
                path: fullPath,
                name: entry.name,
                extension: ext,
                mimeType,
                size: stats.size,
                mtime: stats.mtime,
              });
              seenFilePaths.add(resolvedFullPath);
            }
          }

          if (onProgress && scannedCount % 100 === 0) {
            onProgress(scannedCount, files.length);
          }
        }
      }
    } catch (error) {
      rootsWithErrors.add(documentRoot);
      console.error(`Error scanning directory ${currentDir}:`, error);
    }
  }

  for (const documentRoot of roots) {
    try {
      await fs.promises.access(documentRoot, fs.constants.R_OK);
    } catch (error: unknown) {
      if (isUnavailableRootError(error)) {
        unavailableRoots.push(documentRoot);
        const code = (error as NodeJS.ErrnoException).code ?? "unknown";
        console.warn(
          `[Scanner] Documents directory unavailable, skipping: ${documentRoot} (${code}). ` +
            "Indexed files under this root will be kept.",
        );
        continue;
      }
      throw error;
    }

    const rootsWithErrors = new Set<string>();
    await walk(documentRoot, documentRoot, rootsWithErrors);
    if (rootsWithErrors.has(documentRoot)) {
      rootsWithScanErrors.push(documentRoot);
    } else {
      successfullyScannedRoots.push(documentRoot);
    }
  }

  if (onProgress) {
    onProgress(scannedCount, files.length);
  }

  return {
    files,
    excludedFilePaths,
    successfullyScannedRoots,
    unavailableRoots,
    rootsWithScanErrors,
  };
}

/**
 * Check if a file type is supported (built-in plus optional user plain-text extensions).
 */
export function isSupportedFile(
  filePath: string,
  additionalPlainTextExtensions: ReadonlySet<string> = new Set<string>(),
): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return buildEffectiveExtensionSet(additionalPlainTextExtensions).has(ext);
}
