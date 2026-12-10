type OperationResult = { error: unknown | null };

/** Use the signed-in storage client directly; never mint a bearer download URL. */
export async function downloadPrivateDocument(
  download: () => Promise<{ data: Blob | null; error: unknown | null }>,
): Promise<Blob> {
  const { data, error } = await download();
  if (error || !data) throw new Error("Could not read this file");
  return data;
}

/** Keep the document row when storage deletion fails, so the file stays manageable. */
export async function removeFileBeforeRecord(
  removeFile: () => PromiseLike<OperationResult>,
  removeRecord: () => PromiseLike<OperationResult>,
): Promise<void> {
  const fileResult = await removeFile();
  if (fileResult.error) throw fileResult.error;

  const recordResult = await removeRecord();
  if (recordResult.error) throw recordResult.error;
}
