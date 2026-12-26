import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { IndexManager } from "../ingestion/indexManager";
import { VectorStore } from "../vectorstore/vectorStore";
import { type EmbeddingDynamicHandle, type LMStudioClient } from "@lmstudio/sdk";

function fakeEmbeddingModel(): EmbeddingDynamicHandle {
  return {
    embed: async (text: string) => ({
      embedding: Array.from({ length: 8 }, (_unusedSlot, dimension) => ((text.length + dimension) % 17) / 17),
    }),
  } as unknown as EmbeddingDynamicHandle;
}

function makeManager(
  documentsDirs: string[],
  vectorStore: VectorStore,
  vectorStoreDir: string,
  autoReindex: boolean,
  excludePatterns: string[] = [],
): IndexManager {
  return new IndexManager({
    documentsDirs,
    vectorStore,
    vectorStoreDir,
    embeddingModel: fakeEmbeddingModel(),
    client: {} as LMStudioClient,
    chunkSize: 16,
    chunkOverlap: 2,
    maxConcurrent: 1,
    enableOCR: false,
    autoReindex,
    parseDelayMs: 0,
    excludePatterns,
  });
}

async function remainingFileNames(store: VectorStore): Promise<string[]> {
  const inventory = await store.getFileHashInventory();
  return [...inventory.keys()].map((filePath) => path.basename(filePath)).sort();
}

test("reindex removes chunks for deleted source files and keeps remaining files", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-deleted-"));
  const docs = path.join(root, "docs");
  const db = path.join(root, "db");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "keep.txt"), "keep keep keep keep keep keep keep keep\n".repeat(12));
  fs.writeFileSync(path.join(docs, "gone.txt"), "gone gone gone gone gone gone gone gone\n".repeat(12));

  const store = new VectorStore(db);
  await store.initialize();
  try {
    const first = await makeManager([docs], store, db, true).index();
    assert.equal(first.newFiles, 2);
    assert.deepEqual(await remainingFileNames(store), ["gone.txt", "keep.txt"]);

    fs.unlinkSync(path.join(docs, "gone.txt"));
    const second = await makeManager([docs], store, db, true).index();
    assert.equal(second.removedFiles, 1);
    assert.deepEqual(await remainingFileNames(store), ["keep.txt"]);

    const stats = await store.getStats();
    assert.equal(stats.uniqueFiles, 1);
    const indexJson = fs.readFileSync(path.join(db, "shard_000", "index.json"), "utf8");
    assert.equal(indexJson.includes("gone.txt"), false);
    assert.equal(indexJson.includes("keep.txt"), true);
  } finally {
    await store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("full reindex also removes deleted source files", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-deleted-full-"));
  const docs = path.join(root, "docs");
  const db = path.join(root, "db");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "keep.txt"), "alpha alpha alpha alpha alpha alpha\n".repeat(12));
  fs.writeFileSync(path.join(docs, "gone.txt"), "omega omega omega omega omega omega\n".repeat(12));

  const store = new VectorStore(db);
  await store.initialize();
  try {
    await makeManager([docs], store, db, true).index();
    fs.unlinkSync(path.join(docs, "gone.txt"));
    const full = await makeManager([docs], store, db, false).index();
    assert.equal(full.removedFiles, 1);
    assert.deepEqual(await remainingFileNames(store), ["keep.txt"]);
  } finally {
    await store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unavailable document root does not prune its indexed files", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-missing-root-"));
  const docsA = path.join(root, "docsA");
  const docsB = path.join(root, "docsB");
  const db = path.join(root, "db");
  fs.mkdirSync(docsA);
  fs.mkdirSync(docsB);
  fs.writeFileSync(path.join(docsA, "a.txt"), "aaaa aaaa aaaa aaaa aaaa aaaa aaaa\n".repeat(12));
  fs.writeFileSync(path.join(docsB, "b.txt"), "bbbb bbbb bbbb bbbb bbbb bbbb bbbb\n".repeat(12));

  const store = new VectorStore(db);
  await store.initialize();
  try {
    await makeManager([docsA, docsB], store, db, true).index();
    fs.rmSync(docsB, { recursive: true, force: true });
    const second = await makeManager([docsA, docsB], store, db, true).index();
    assert.equal(second.removedFiles, 0);
    assert.deepEqual(await remainingFileNames(store), ["a.txt", "b.txt"]);
  } finally {
    await store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("exclude patterns do not delete already indexed files", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-exclude-keep-"));
  const docs = path.join(root, "docs");
  const db = path.join(root, "db");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, "keep.txt"), "keep keep keep keep keep keep keep keep\n".repeat(12));
  fs.writeFileSync(path.join(docs, "skip.txt"), "skip skip skip skip skip skip skip skip\n".repeat(12));

  const store = new VectorStore(db);
  await store.initialize();
  try {
    await makeManager([docs], store, db, true).index();
    const second = await makeManager([docs], store, db, true, ["skip.txt"]).index();
    assert.equal(second.removedFiles, 0);
    assert.deepEqual(await remainingFileNames(store), ["keep.txt", "skip.txt"]);
  } finally {
    await store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
