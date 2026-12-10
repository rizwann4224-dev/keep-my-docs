/**
 * End-to-end tests for POST /api/study with every network call mocked.
 *
 * The bug these guard against is the one that haunted the app for a month:
 * a provider answering HTTP 200 with a body this route could not parse —
 * an in-stream failure frame, a buffered non-streaming completion, a stream
 * that ends with no content — became "no text was produced": every run in
 * the Answer & marking tab failed, nothing was saved, and the user was told
 * only that the answer "stopped before it was complete".
 *
 * The route must either extract the text that IS in the body or report the
 * provider's own failure words — never a silent empty run. When one provider
 * ends empty, every OTHER configured provider family gets a chance before
 * the run is declared failed.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";

import { Route } from "../src/routes/api/study.ts";
import { deltaFromPayload, errorFromPayload, extractBodyText } from "../src/routes/api/study.ts";
import { INCOMPLETE_MARKER } from "../src/lib/stream-safety.ts";
import { resetGeminiKeyState } from "../src/lib/gemini-keys.ts";

const SUBJECT_ID = "123e4567-e89b-42d3-a456-426614174000";
const USER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

type PostHandler = (ctx: { request: Request }) => Promise<Response>;
const post = (Route as unknown as { options: { server: { handlers: { POST: PostHandler } } } })
  .options.server.handlers.POST;

/** What a test scripts for a given outbound URL; null/undefined falls through. */
type Scripted = (url: string, init: RequestInit | undefined) => Response | null | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** The happy-path Supabase surface: auth user, empty selects, accepted insert. */
function supabaseScript(url: string, init: RequestInit | undefined): Response | null {
  if (url.includes("/auth/v1/user")) {
    return jsonResponse({
      id: USER_ID,
      aud: "authenticated",
      role: "authenticated",
      email: "t@e.st",
    });
  }
  if (url.includes("/rest/v1/")) {
    if ((init?.method ?? "GET").toUpperCase() === "POST") return jsonResponse([], 201);
    return jsonResponse([]);
  }
  return null;
}

async function runStudy(
  body: Record<string, unknown>,
  script: Scripted,
): Promise<{ status: number; text: string; urls: string[]; saved: boolean }> {
  const original = globalThis.fetch;
  const urls: string[] = [];
  let saved = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    urls.push(url);
    if (url.includes("/rest/v1/qa_entries") && (init?.method ?? "GET").toUpperCase() === "POST") {
      saved = true;
    }
    const scripted = script(url, init);
    if (scripted) return scripted;
    const fromSupabase = supabaseScript(url, init);
    if (fromSupabase) return fromSupabase;
    return new Response(`test mock: unhandled outbound call → ${url}`, { status: 599 });
  }) as typeof globalThis.fetch;

  try {
    const request = new Request("http://localhost/api/study", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({
        subjectId: SUBJECT_ID,
        mode: "ask",
        question: "What is 2+2?",
        ...body,
      }),
    });
    const response = await post({ request });
    return { status: response.status, text: await response.text(), urls, saved };
  } finally {
    globalThis.fetch = original;
  }
}

/** Run `fn` with the given AI keys present (and everything else cleared). */
async function withKeys(keys: Record<string, string>, fn: () => Promise<void>): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(keys)) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  try {
    await fn();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetGeminiKeyState();
  }
}

const GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";

test("a 200 stream carrying only a provider failure frame reports the provider's own words", async () => {
  await withKeys({ LOVABLE_API_KEY: "test-gateway-key" }, async () => {
    const result = await runStudy({}, (url) =>
      url.includes("ai.gateway.lovable.dev")
        ? sseResponse('data: {"error":{"message":"AI credits exhausted"}}\n\n')
        : null,
    );
    assert.equal(result.status, 200);
    assert.ok(
      result.text.includes(INCOMPLETE_MARKER),
      `the run must be flagged failed, got: ${result.text.slice(0, 300)}`,
    );
    assert.ok(
      result.text.includes("AI credits exhausted"),
      `the provider's failure must reach the user, got: ${result.text.slice(0, 300)}`,
    );
    assert.equal(result.saved, false, "a failed run is never saved as a result");
  });
});

test("a 200 body that is a buffered non-streaming completion still yields its answer", async () => {
  await withKeys({ LOVABLE_API_KEY: "test-gateway-key" }, async () => {
    const answer = "The answer the model actually wrote, buffered by the gateway.";
    const result = await runStudy({}, (url) =>
      url.includes("ai.gateway.lovable.dev")
        ? jsonResponse({ choices: [{ message: { content: answer } }] })
        : null,
    );
    assert.equal(result.status, 200);
    assert.ok(result.text.includes(answer), `answer missing, got: ${result.text.slice(0, 300)}`);
    assert.ok(
      !result.text.includes(INCOMPLETE_MARKER),
      `a complete answer must not be flagged failed, got: ${result.text.slice(0, 300)}`,
    );
    assert.equal(result.saved, true, "a complete answer is saved to history");
  });
});

test("a normal SSE stream passes through unchanged (regression guard)", async () => {
  await withKeys({ LOVABLE_API_KEY: "test-gateway-key" }, async () => {
    const result = await runStudy({}, (url) =>
      url.includes("ai.gateway.lovable.dev")
        ? sseResponse(
            'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"from the gateway."},"finish_reason":"stop"}]}\n\n' +
              "data: [DONE]\n\n",
          )
        : null,
    );
    assert.equal(result.status, 200);
    assert.ok(result.text.includes("Hello from the gateway."), `got: ${result.text.slice(0, 300)}`);
    assert.ok(!result.text.includes(INCOMPLETE_MARKER));
    assert.equal(result.saved, true);
  });
});

test("a 200 body with nothing at all in it still fails visibly as an empty run", async () => {
  await withKeys({ LOVABLE_API_KEY: "test-gateway-key" }, async () => {
    const result = await runStudy({}, (url) =>
      url.includes("ai.gateway.lovable.dev") ? new Response("", { status: 200 }) : null,
    );
    assert.equal(result.status, 200);
    assert.ok(
      result.text.includes(INCOMPLETE_MARKER),
      `an empty run must be flagged, got: ${result.text.slice(0, 300)}`,
    );
    assert.ok(result.text.includes("no text was produced"));
    assert.equal(result.saved, false);
  });
});

test("when the first provider ends empty, another configured provider serves the run", async () => {
  await withKeys(
    { GEMINI_API_KEY: "test-gemini-key", LOVABLE_API_KEY: "test-gateway-key" },
    async () => {
      const answer = "Recovered by the fallback provider after Gemini returned nothing.";
      const result = await runStudy({}, (url) => {
        if (url.includes("generativelanguage.googleapis.com")) {
          // A perfectly healthy-looking stream that carries only thought parts —
          // nothing an answer can be built from.
          return sseResponse(
            'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"thinking…"}]},"finishReason":"STOP"}]}\n\n',
          );
        }
        if (url.includes("ai.gateway.lovable.dev")) {
          return sseResponse(
            'data: {"choices":[{"delta":{"content":"' +
              answer +
              '"},"finish_reason":"stop"}]}\n\n' +
              "data: [DONE]\n\n",
          );
        }
        return null;
      });
      assert.equal(result.status, 200);
      assert.ok(result.text.includes(answer), `got: ${result.text.slice(0, 400)}`);
      assert.ok(!result.text.includes(INCOMPLETE_MARKER));
      assert.equal(result.saved, true, "the recovered answer is saved");
      assert.ok(
        result.urls.some((u) => u.includes("ai.gateway.lovable.dev")),
        "the fallback provider must actually be called",
      );
    },
  );
});

test("payloads are read by shape, not by the dialect the source is assumed to speak", () => {
  // OpenAI delta on the OpenAI-shaped endpoint.
  assert.equal(deltaFromPayload("gateway", '{"choices":[{"delta":{"content":"hi"}}]}'), "hi");
  // Google dialect arriving on a gateway stream (a gateway fronting Google models).
  assert.equal(
    deltaFromPayload("gateway", '{"candidates":[{"content":{"parts":[{"text":"yo"}]}}]}'),
    "yo",
  );
  // Thought parts never become the answer.
  assert.equal(
    deltaFromPayload(
      "google",
      '{"candidates":[{"content":{"parts":[{"thought":true,"text":"hmm"},{"text":"real"}]}}]}',
    ),
    "real",
  );
  // A buffered non-streaming completion.
  assert.equal(
    deltaFromPayload("gateway", '{"choices":[{"message":{"content":"buffered"}}]}'),
    "buffered",
  );
  // OpenAI content-part arrays.
  assert.equal(
    deltaFromPayload(
      "gateway",
      '{"choices":[{"delta":{"content":[{"type":"text","text":"parts"}]}}]}',
    ),
    "parts",
  );
  // Responses-API events, which some gateways front even on chat routes.
  assert.equal(
    deltaFromPayload("gateway", '{"type":"response.output_text.delta","delta":"event"}'),
    "event",
  );
});

test("failure frames are read from any dialect", () => {
  assert.equal(errorFromPayload('{"error":{"message":"credits gone"}}'), "credits gone");
  assert.equal(errorFromPayload('{"error":"quota exceeded"}'), "quota exceeded");
  assert.equal(errorFromPayload('{"type":"error","message":"policy block"}'), "policy block");
  assert.equal(
    errorFromPayload('{"type":"response.failed","response":{"error":{"message":"boom"}}}'),
    "boom",
  );
  assert.equal(errorFromPayload('{"choices":[{"delta":{"content":"ok"}}]}'), null);
  assert.equal(errorFromPayload("data: [DONE]"), null);
});

test("a 200 body that is not the stream we asked for is still read", () => {
  const buffered = extractBodyText(
    '{"choices":[{"message":{"content":"answer"}}]}',
    "application/json",
  );
  assert.equal(buffered.text, "answer");

  const ndjson = extractBodyText(
    '{"choices":[{"delta":{"content":"a"}}]}\n{"choices":[{"delta":{"content":"b"}}]}',
    "application/json",
  );
  assert.equal(ndjson.text, "ab");

  const errorDoc = extractBodyText('{"error":{"message":"nope"}}', "application/json");
  assert.equal(errorDoc.text, "");
  assert.equal(errorDoc.failure, "nope");

  const html = extractBodyText("<html><body>login</body></html>", "text/html");
  assert.match(html.failure ?? "", /HTML page/);

  // Frames were already parsed line-by-line while streaming — nothing to add.
  assert.deepEqual(extractBodyText('data: {"candidates":[]}\n', "text/event-stream"), {
    text: "",
    failure: null,
  });
  assert.deepEqual(extractBodyText("", ""), { text: "", failure: null });
});
