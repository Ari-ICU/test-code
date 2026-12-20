# AI workforce

Review the exact data in **Preview batch** before submission. A browser submission shares the displayed source, context and applicable project knowledge with the selected service. Use only permitted accounts and material. No paid API key is required.

| Stage | Browser provider | Saved result |
| --- | --- | --- |
| 101 | Gemini translator | Khmer draft and issues |
| 102 | Configured Gemini reviewer | Source comparison, corrections and issues |
| 103 | Connected ChatGPT worker | Unchanged text goes to human review. A different text becomes a proposal. |
| 102 recheck | Gemini reviewer | Decide between original meaning and proposal before human review. |

The operator starts each batch and each stage. The service persists the task before enqueueing. Model checks and browser prompts share the workforce review queue. A single project accepts one active batch at a time. No automatic browser resubmission follows an ambiguous outcome. If a challenge, quota, login or timeout blocks a request, inspect the provider manually. Reconnect through Accounts once ready. Review any existing response before retrying. Cancel discards late results. A message already submitted cannot be recalled.

The existing media reviewer also holds live final-language corrections for semantic rechecking. Use Retry Failed to send a pending suggestion back to the reviewer. Its legacy executor interface retains compatibility with existing scripted tests.

## Manual and local use

Copy the prompt and paste the raw response under Manual JSON response. For a one-segment batch the shape is

```json
{"items":[{"id":"seg_000001","target":"សួស្តី","issues":[]}]}
```

Never reuse a response from another batch. Include every requested ID in order. No source or timing fields are accepted. A human can also type a draft, save, perform a full bilingual and language review, record their name under **Record human review**, then explicitly approve. A manual review discards any pending alternative. Names are operator attestations.

For offline use, install a compatible llama-cli and set the backend environment variable `STUDIO_GGUF_MODEL` to an absolute path ending in `.gguf`. Restart the backend. **Run locally** invokes the installed executable in offline single-turn mode using a private temporary file. Check the model's context size and Khmer support before use. The adapter applies the same ID checks and pauses on failure. No model is installed or downloaded by this feature.

Room results represent review activity. An absent Chinese source remains unverified. Native review is still necessary for fluency, accuracy and register.

## V8 media review

Studio groups a translated episode into batches of up to 10, 12 or 15 lines according to dialogue length. Scene boundaries and smaller user limits can shorten them. A retry preserves the saved batch boundaries and subtitle IDs.

Up to two available Gemini accounts can review different batches at once. Studio checks the model separately on each account and serializes Chrome controls on a shared port. If a model picker fails before submission, the other account can take over. A timeout after submission leaves that batch unresolved. ChatGPT final review runs in sequence while Gemini works on later batches.

Gemini waits 120 seconds plus 12 seconds per line for the first review row, with a minimum of 180 seconds and a maximum of 360 seconds. Placeholder text and code fences do not start the inactivity timer. Once a review row starts, the browser allows 90 seconds without changes and up to 90 seconds beyond the initial budget. Status messages include the first text time and time since the last change. Check these separately when diagnosing a timeout.

A readable response with missing or invalid rows triggers targeted repair. An unreadable response requires rechecking the affected group. Unknown and duplicate IDs invalidate the batch. A completed, approved review can be reused only for the same draft, context, model and final review policy.

V8 resumes interrupted media reviews at safe checkpoints between requests. Set `STUDIO_AUTO_RESUME_REVIEWS=false` to disable startup recovery. Older reviews remain opt-in with `STUDIO_AUTO_RESUME_REVIEWS=true`. An ambiguous in-flight request, a failed batch or a changed draft prevents automatic resubmission.
