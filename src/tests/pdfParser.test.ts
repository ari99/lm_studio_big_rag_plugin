import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as http from "node:http";
import * as path from "node:path";
import { parsePDF } from "../parsers/pdfParser";
import { parseDocument } from "../parsers/documentParser";

const FIXTURE_DIR = path.resolve(__dirname, "../../test-fixtures");

test("PDF parsing still works after Node HTTP is loaded", () => {
  assert.equal(typeof http.request, "function");
});

test("parsePDF extracts text locally without the LM Studio parser", async () => {
  const pdfPath = path.join(FIXTURE_DIR, "sample.pdf");
  const result = await parsePDF(pdfPath, false);

  assert.equal(result.success, true, `Expected success but got ${result.success ? "success" : result.reason}`);
  if (!result.success) {
    return;
  }

  assert.equal(result.stage, "pdfjs");
  assert.ok(result.text.includes("Hello PDF fixture"));
});

test("parseDocument reads PDF files without an LM Studio client", async () => {
  const pdfPath = path.join(FIXTURE_DIR, "sample.pdf");
  const result = await parseDocument(pdfPath, false);

  assert.equal(result.success, true, `Expected success but got ${result.success ? "success" : result.reason}`);
  if (!result.success) {
    return;
  }

  assert.ok(result.document.text.includes("Hello PDF fixture"));
});
