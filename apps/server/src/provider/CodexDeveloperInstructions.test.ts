import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexAgentRulesContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
describe("Codex agent rules context", () => {
  it("sends no entry without rules", () => {
    NodeAssert.deepEqual(buildCodexAgentRulesContext(" "), {});
  });

  it("splits long rules into ordered entries within the cap, losing no text", () => {
    const line = "Regra: responda em português e peça permissão antes de alterar arquivos. 🦊";
    const rules = [
      ...Array.from({ length: 120 }, (_, index) => `${index}. ${line}`),
      "x".repeat(9_000),
    ].join("\n");
    const context = buildCodexAgentRulesContext(rules);
    const keys = Object.keys(context);

    NodeAssert.ok(keys.length > 2);
    NodeAssert.deepEqual(keys, [...keys].toSorted());
    NodeAssert.equal(keys[0], "t3_code_user_rules_01");
    for (const entry of Object.values(context)) {
      NodeAssert.equal(entry.kind, "application");
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
    }
    NodeAssert.equal(
      Object.values(context)
        .map((entry) => entry.value)
        .join("")
        .replaceAll("\n", ""),
      `<user_agent_rules>\n${rules}\n</user_agent_rules>`.replaceAll("\n", ""),
    );
  });
});
