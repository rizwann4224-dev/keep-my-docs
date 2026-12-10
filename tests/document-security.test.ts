import assert from "node:assert/strict";
import test from "node:test";
import { downloadPrivateDocument, removeFileBeforeRecord } from "../src/lib/document-security.ts";

test("document downloads use the supplied authenticated storage operation", async () => {
  const file = new Blob(["private study material"]);
  let downloadedPath = "";
  const result = await downloadPrivateDocument(async () => {
    downloadedPath = "owner/document.pdf";
    return { data: file, error: null };
  });

  assert.equal(downloadedPath, "owner/document.pdf");
  assert.equal(result, file);
});

test("document download errors never return a file", async () => {
  await assert.rejects(
    downloadPrivateDocument(async () => ({ data: null, error: new Error("denied") })),
    /Could not read this file/,
  );
});

test("document metadata is retained when storage deletion fails", async () => {
  let recordDeleteAttempted = false;
  const storageError = new Error("storage unavailable");

  await assert.rejects(
    removeFileBeforeRecord(
      async () => ({ error: storageError }),
      async () => {
        recordDeleteAttempted = true;
        return { error: null };
      },
    ),
    (error) => error === storageError,
  );

  assert.equal(recordDeleteAttempted, false);
});

test("document metadata is deleted only after storage removal succeeds", async () => {
  const calls: string[] = [];

  await removeFileBeforeRecord(
    async () => {
      calls.push("file");
      return { error: null };
    },
    async () => {
      calls.push("record");
      return { error: null };
    },
  );

  assert.deepEqual(calls, ["file", "record"]);
});
