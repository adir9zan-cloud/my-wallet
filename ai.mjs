// Counts every AI call and notices when the Claude usage limit is reached.
// After the first limit error, every further call in this run fails at once, so a scan never acts on half its answers.
import { askClaude } from "./agents.mjs";

export class AiLimitError extends Error {}
export const isLimitError = (e) =>
  /usage limit|limit reached|weekly limit|session limit|rate.?limit|usage credits|credit balance|too many requests/i.test(String(e?.message ?? e));

export function makeAsk(state, base = askClaude) {
  const ctl = { hit: false, calls: 0 };
  const ask = async (prompt, model) => {
    if (ctl.hit) throw new AiLimitError("AI limit reached earlier in this run");
    ctl.calls++;
    state.aiCalls = (state.aiCalls || 0) + 1;
    try { return await base(prompt, model); }
    catch (e) {
      if (isLimitError(e)) {
        if (!ctl.hit) state.aiLimitHits = (state.aiLimitHits || 0) + 1; // one limit event, even if parallel calls fail together
        ctl.hit = true; throw new AiLimitError(String(e.message || e));
      }
      throw e;
    }
  };
  return { ask, ctl };
}
