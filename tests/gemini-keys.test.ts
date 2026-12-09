test("marking continuation keys include the marking-only key", () => {
  withGeminiEnv(() => {
    process.env["GEMINI_API_KEY"] = "";
    process.env["GEMINI_API_KEY_BACKUP"] = "";
    process.env["GOOGLE_API_KEY"] = "";
    process.env["gemini"] = "";

    assert.deepEqual(orderedMarkingGeminiKeys(), ["marking-only-test-key"]);
    assert.deepEqual(continuationMarkingGeminiKeys(), ["marking-only-test-key"]);
  });
});
