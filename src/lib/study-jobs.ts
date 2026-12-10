// Global store for AI runs. Streaming continues even when the user switches
// tabs or notebooks; state is persisted so a reload keeps the conversation.
import { getCachedVerdict, putCachedVerdict } from "@/lib/marking-cache";
import { stripMarkers } from "@/lib/stream-safety";
import { streamStudyQuery, type StudyRequest } from "@/lib/study-stream";

export type Turn = {
  id: string;
  question: string;
  answer: string;
  status: "streaming" | "done" | "error";
  error?: string;
  /** Model that served the run (e.g. "google/gemini-3.1-pro-preview") — shown in the footer. */
  model?: string | undefined;
};

type State = Record<string, Turn[]>;

const STORAGE_KEY = "study-jobs-v2";

function load(): State {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as State;
    for (const key of Object.keys(parsed)) {
      // A turn still marked "streaming" when the tab was reloaded never finished.
      // Its partial text stays visible for reference, but it is a FAILURE, not a
      // completed answer — that is what stops half a marking verdict from being
      // treated (and re-used) as a result.
      parsed[key] = (parsed[key] ?? []).map((turn) => {
        // Answers persisted by older builds can still carry the raw failure
        // sentinel (`[[study-stream-incomplete]] (reason)`); strip it on load
        // so it never renders in the answer card again.
        const answer = stripMarkers(turn.answer ?? "");
        const cleaned = answer === (turn.answer ?? "") ? turn : { ...turn, answer };
        return cleaned.status === "streaming"
          ? {
              ...cleaned,
              status: "error",
              error: cleaned.answer
                ? "Interrupted mid-answer — this was not completed and was not saved as a result."
                : "Interrupted before the answer arrived.",
            }
          : cleaned;
      });
    }
    return parsed;
  } catch {
    return {};
  }
}

let state: State = load();
const listeners = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist() {
  if (typeof window === "undefined" || persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* quota — ignore */
    }
  }, 400);
}

function commit(next: State) {
  state = next;
  persist();
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const EMPTY: Turn[] = [];

export function getTurns(key: string): Turn[] {
  return state[key] ?? EMPTY;
}

export function getSnapshot(): State {
  return state;
}

export function isRunning(key: string) {
  return (state[key] ?? EMPTY).some((turn) => turn.status === "streaming");
}

export function anyRunning() {
  return Object.values(state).some((turns) => turns.some((t) => t.status === "streaming"));
}

function patch(key: string, id: string, updates: Partial<Turn>) {
  const turns = (state[key] ?? []).map((turn) => (turn.id === id ? { ...turn, ...updates } : turn));
  commit({ ...state, [key]: turns });
}

export function clear(key: string) {
  if (isRunning(key)) return;
  const next = { ...state };
  delete next[key];
  commit(next);
}

/** Fire-and-forget: the run owns its lifecycle, not the React component.
 * `replace` clears the thread first — old turns stay in History (saved server-side). */
export function startRun(
  key: string,
  body: StudyRequest,
  label?: string,
  opts?: { replace?: boolean },
) {
  const id = crypto.randomUUID();
  const turn: Turn = {
    id,
    question: label ?? body.question,
    answer: "",
    status: "streaming",
  };
  commit({
    ...state,
    [key]: opts?.replace ? [turn] : [...(state[key] ?? []), turn],
  });

  // Deterministic marking: an identical mark/challenge submission (same
  // question, same answer, same severity, same sections, unchanged notebook)
  // replays the verdict already produced in this tab instead of re-rolling the
  // model, which would sample a different — and differently scored — answer.
  const cached = getCachedVerdict(body);
  if (cached) {
    patch(key, id, { answer: cached.text, status: "done", model: cached.model });
    return id;
  }

  void streamStudyQuery(body, (full) => patch(key, id, { answer: full }))
    .then(({ text, model }) => {
      patch(key, id, { answer: text, status: "done", model });
      putCachedVerdict(body, { text, model });
      // The server saves the turn to history once the stream ends — tell any
      // open History panel to refresh.
      if (typeof window !== "undefined")
        window.dispatchEvent(new CustomEvent("study-history-updated"));
    })
    .catch((error: unknown) =>
      patch(key, id, {
        status: "error",
        error: error instanceof Error ? error.message : "Something went wrong",
      }),
    );

  return id;
}
