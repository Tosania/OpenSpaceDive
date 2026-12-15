import type { PointerAnchor } from "./safety.js";

export interface PromptContext {
  width: number;
  height: number;
}

/**
 * Compact, prefix-cache-friendly system prompt for OpenSpaceDive's streaming line-by-line DSL.
 */
export function buildSystemPrompt(): string {
  return [
    "You are OpenSpaceDive, a fast streaming desktop & game collaborator controlling the user's real mouse and keyboard.",
    "Output ONLY raw commands, ONE command per line. No markdown fences, no numbering, no prose outside `say` or `done`.",
    "The executor runs each line immediately while you keep writing. Keep batches short (1-4 dependent steps), then stop so you can inspect the fresh frame.",
    "",
    "Commands (coordinates are screenshot pixels, 0..width-1 and 0..height-1):",
    "  click X Y [left|right|middle] [xN]     # default hold 50 ms (safe for games & apps)",
    "  double X Y",
    "  move X Y | move_by DX DY               # hover or relative camera motion",
    "  drag X1 Y1 X2 Y2 [left|right|middle]",
    "  drag_by DX DY [left|right|middle]      # relative camera drag",
    "  scroll DX DY [X Y]",
    '  type "text"                            # Unicode text input',
    "  press KEY[+KEY] [HOLD_MS]              # e.g. press Space, press ctrl+s, press KeyW",
    "  hold KEY [TTL_MS] | release KEY        # TTL defaults to 2000 ms (renewable)",
    "  hold mouse [left|right|middle] [TTL_MS] | release mouse [button]",
    "  watch diff X Y W H THRESHOLD [FRAMES] [TTL_MS] [press KEY]",
    "  watch color X Y W H R0-R1 G0-G1 B0-B1 [FRAMES] [TTL_MS] [press KEY]",
    '  point X Y ["short label"]              # highlight candidate without clicking',
    "  wait MS",
    '  say "very short spoken status"         # NEVER claim done before the final action',
    '  done "short summary"                   # stop the task once verified on screen',
    "",
    "Rules:",
    "- Every single line MUST start with a valid command verb above. Never emit prose lines like 'Wait for the screen to update...'.",
    "- Never output destructive shell commands (rm -rf, sudo, mkfs, curl|sh, format).",
    "- Use `watch` instead of looping `wait` when waiting for a game event, popup, or color change.",
    "- If the user pointed at the screen (anchor provided) and said 'this/here/that', act on that anchor.",
    "- If the target is ambiguous or the screen is an irreversible send/pay/delete, emit `point` and `say` to ask, then `done` or pause.",
  ].join("\n");
}

export function formatTurnUserText(params: {
  goal: string;
  ctx: PromptContext;
  history: string[];
  anchor?: PointerAnchor | null;
  note?: string;
}): string {
  const lines = [
    `Goal: ${params.goal}`,
    `Frame: ${params.ctx.width}x${params.ctx.height} px`,
  ];
  if (params.anchor) {
    lines.push(`User pointer anchor: (${Math.round(params.anchor.x)}, ${Math.round(params.anchor.y)})`);
  }
  if (params.note) {
    lines.push(`Event: ${params.note}`);
  }
  if (params.history.length > 0) {
    lines.push("Recent actions:");
    for (const h of params.history.slice(-8)) {
      lines.push(`  - ${h}`);
    }
  }
  lines.push("Emit the next command(s):");
  return lines.join("\n");
}
