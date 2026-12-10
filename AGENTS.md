<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Keep `GEMINI_API_KEY_MARKING` separate from shared Gemini keys and consult it only for mark/challenge requests; marking must be isolated while answers retain their normal key order.
- Read private documents through the authenticated storage client, never long-lived signed URLs, so access remains tied to the session.
- Keep caller-provided ICAP task text in user content and the provider system policy server-owned, preventing callers from replacing privileged instructions.
