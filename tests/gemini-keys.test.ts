import test from "node:test";
import assert from "node:assert/strict";

import {
  configuredGeminiKeys,
  continuationGeminiKeys,
  markGeminiKeyHealthy,
  markGeminiKeyLimited,
  orderedGeminiKeys,
  resetGeminiKeyState,
} from "../src/lib/gemini-keys.ts";

const ENV_KEYS = ["GEMINI_API_KEY", "GEMINI_API_KEY_BACKUP", "GOOGLE_API_KEY", "gemini"];

function withGeminiEnv(run: () => void) {
  const previous = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env["GEMINI_API_KEY"] = "primary-test-key";
  process.env["GEMINI_API_KEY_BACKUP"] = "backup-test-key";
  process.env["GOOGLE_API_KEY"] = "legacy-google-test-key";
  process.env["gemini"] = "legacy-gemini-test-key";
  resetGeminiKeyState();
  try {
    run();
  } finally {
    resetGeminiKeyState();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("the configured Gemini primary and backup stay ahead of legacy aliases", () => {
  withGeminiEnv(() => {
    assert.deepEqual(configuredGeminiKeys(), [
      "primary-test-key",
      "backup-test-key",
      "legacy-google-test-key",
      "legacy-gemini-test-key",
    ]);
  });
});

test("a limited primary yields to the backup and returns to first place after cooldown", () => {
  withGeminiEnv(() => {
    const now = 1_000;
    markGeminiKeyLimited("primary-test-key", undefined, now);
    assert.equal(orderedGeminiKeys(now + 1)[0], "backup-test-key");
    assert.equal(orderedGeminiKeys(now + 60_001)[0], "primary-test-key");
    markGeminiKeyHealthy("primary-test-key");
    assert.equal(orderedGeminiKeys(now + 2)[0], "primary-test-key");
  });
});

test("continuation prefers the active key unless its response was empty", () => {
  withGeminiEnv(() => {
    assert.deepEqual(continuationGeminiKeys("primary-test-key"), [
      "primary-test-key",
      "backup-test-key",
      "legacy-google-test-key",
      "legacy-gemini-test-key",
    ]);
    assert.deepEqual(continuationGeminiKeys("primary-test-key", false), [
      "backup-test-key",
      "legacy-google-test-key",
      "legacy-gemini-test-key",
      "primary-test-key",
    ]);
  });
});

test("a cooling-down key is never promoted ahead of a ready continuation key", () => {
  withGeminiEnv(() => {
    const now = 1_000;
    markGeminiKeyLimited("primary-test-key", undefined, now);
    assert.deepEqual(continuationGeminiKeys("primary-test-key", true, now + 1), [
      "backup-test-key",
      "legacy-google-test-key",
      "legacy-gemini-test-key",
      "primary-test-key",
    ]);
  });
});