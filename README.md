# Harshwhinny Review

Ephemeral checkout-scoped code review for Sweetiebot GPT worker windows and the codex-pony GitHub App. No persistent index, embeddings, remote clone, or independent model service.

## Engine

Node 20+; run `npm test`. The active local checkout must be clean: the engine reads exact tracked Git objects from its HEAD and resolves the supplied PR base to a unique merge base. Untracked and ignored files, common credential paths, symlinks, and submodules are excluded. The host must also screen tracked content for secrets before sending it to GPT. Workers review every changed path and can request related source ranges from HEAD or the common ancestor, paginated file inventories, or paginated literal searches. Context and cache are in memory only. Oversized, binary, protected, and failed reviews are explicitly incomplete and block automatic publication. A final GPT session synthesizes the overall review.

## Sweetiebot host contract

`reviewCheckout({directory, baseRef, runSession, concurrency, signal, onProgress})` returns a revision-bound report. The host provides `runSession({kind, sessionId, round, prompt, signal})`, opens GPT worker windows, continues the same chat for matching session IDs, and returns JSON through its existing local handoff. The host must obtain consent to send source, screen secrets, close owned windows on cancellation, and avoid persisting prompts and results. The browser/window adapter is not yet implemented here.

`publishReview({request, repository, number, review})` takes Kefania's verified codex-pony App transport (never a user or CLI fallback), checks PR revisions and duplicate bot reviews, and posts a nonblocking review with inline suggestions and an overall comment. The host must confirm publication and serialize it per PR. App installation on the target is required. Live Sweetiebot integration and App authentication must still be wired and tested.
