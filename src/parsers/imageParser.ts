/**
 * Parse image files using OCR (Tesseract).
 * Loaded lazily so PDF text extraction is not affected by Tesseract's Node HTTP stack.
 */
export async function parseImage(filePath: string): Promise<string> {
  type ImageOcrWorker = {
    recognize: (image: string) => Promise<{ data: { text: string } }>;
    terminate: () => Promise<unknown>;
  };
  let worker: ImageOcrWorker | null = null;
  try {
    const { createWorker } = await import("tesseract.js");
    worker = await createWorker("eng");

    const {
      data: { text },
    } = await worker.recognize(filePath);

    return text
      .replace(/\s+/g, " ")
      .replace(/\n+/g, "\n")
      .trim();
  } catch (error) {
    console.error(`Error parsing image file ${filePath}:`, error);
    return "";
  } finally {
    if (worker !== null) {
      try {
        await worker.terminate();
      } catch (terminateError) {
        console.warn(
          `Failed to stop OCR worker for ${filePath}:`,
          terminateError instanceof Error ? terminateError.message : terminateError,
        );
      }
    }
  }
}
