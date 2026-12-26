import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  VectorStore,
  formatVectraIndexWithChunkNewlines,
  type DocumentChunk,
} from "../vectorstore/vectorStore";

function makeChunk(fileName: string, chunkIndex: number): DocumentChunk {
  return {
    id: `${fileName}-${chunkIndex}`,
    text: `${fileName} chunk ${chunkIndex} with searchable words`,
    vector: [0.1, 0.2, 0.3, 0.4],
    filePath: `/tmp/${fileName}`,
    fileName,
    fileHash: `${fileName}-hash`,
    chunkIndex,
    metadata: {},
  };
}

test("formatVectraIndexWithChunkNewlines puts each item on its own line", () => {
  const compact = JSON.stringify({
    version: 1,
    metadata_config: {},
    items: [
      { id: "one", metadata: { text: "alpha" } },
      { id: "two", metadata: { text: "beta" } },
    ],
  });
  const formatted = formatVectraIndexWithChunkNewlines(compact);
  const lines = formatted.trimEnd().split("\n");
  assert.equal(lines.length, 4);
  assert.equal(JSON.parse(formatted).items.length, 2);
  assert.ok(formatted.includes("\n{"));
});

test("opening an existing compact store rewrites chunks onto separate lines", async () => {
  const db = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-newlines-init-"));
  const store = new VectorStore(db);
  await store.initialize();
  try {
    await store.addChunks([makeChunk("one.txt", 0), makeChunk("two.txt", 0)]);
  } finally {
    await store.close();
  }

  const indexPath = path.join(db, "shard_000", "index.json");
  const compact = JSON.stringify(JSON.parse(fs.readFileSync(indexPath, "utf8")));
  fs.writeFileSync(indexPath, compact, "utf8");
  assert.equal(compact.includes("\n"), false);

  const reopened = new VectorStore(db);
  await reopened.initialize();
  try {
    const raw = fs.readFileSync(path.join(db, "shard_000", "index.json"), "utf8");
    const parsed = JSON.parse(raw) as { items: unknown[] };
    assert.equal(parsed.items.length, 2);
    assert.ok(raw.includes("\n"), "initialize should rewrite compact index.json with newlines");
  } finally {
    await reopened.close();
    fs.rmSync(db, { recursive: true, force: true });
  }
});

test("vector store writes one chunk per line after indexing", async () => {
  const db = fs.mkdtempSync(path.join(os.tmpdir(), "big-rag-newlines-"));
  const store = new VectorStore(db);
  await store.initialize();
  try {
    await store.addChunks([makeChunk("one.txt", 0), makeChunk("two.txt", 0)]);
    await store.writeChunkNewlines();
    const indexPath = path.join(db, "shard_000", "index.json");
    const raw = fs.readFileSync(indexPath, "utf8");
    const parsed = JSON.parse(raw) as { items: Array<{ metadata?: { fileName?: string } }> };
    assert.equal(parsed.items.length, 2);
    assert.ok(raw.includes("\n"), "index.json should contain newlines");
    const itemLines = raw
      .split("\n")
      .filter((line) => line.startsWith("{") && line.includes('"chunkIndex"'));
    assert.equal(itemLines.length, 2);

    const results = await store.search([0.1, 0.2, 0.3, 0.4], 2, 0);
    assert.equal(results.length, 2);
  } finally {
    await store.close();
    fs.rmSync(db, { recursive: true, force: true });
  }
});
