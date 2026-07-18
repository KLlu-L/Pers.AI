/** Tests for TTS SecretRef assignment ownership. */
import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { collectTtsApiKeyAssignments } from "./runtime-config-collectors-tts.js";
import { createResolverContext } from "./runtime-shared.js";

const TTS_KEY_REF = {
  source: "env",
  provider: "default",
  id: "ELEVENLABS_API_KEY",
} as const;

function createContext() {
  return createResolverContext({
    sourceConfig: {} as OpenClawConfig,
    env: {},
  });
}

function envRef(id: string) {
  return { source: "env" as const, provider: "default", id };
}

describe("collectTtsApiKeyAssignments", () => {
  it("assigns active TTS provider SecretRefs to the shared TTS capability owner", () => {
    const tts = {
      providers: {
        elevenlabs: {
          apiKey: TTS_KEY_REF,
        },
      },
    };
    const context = createContext();

    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "messages.tts",
      defaults: undefined,
      context,
    });

    expect(context.assignments).toHaveLength(1);
    expect(context.assignments[0]).toMatchObject({
      path: "messages.tts.providers.elevenlabs.apiKey",
      expected: "string",
      ownerKind: "capability",
      ownerId: "tts",
      requiredForGateway: false,
      disposition: "isolate",
    });

    const resolved = "redacted";
    context.assignments[0]?.apply(resolved);
    expect(tts.providers.elevenlabs.apiKey).toBe(resolved);
  });

  it("keeps inactive TTS provider SecretRefs out of resolution", () => {
    const tts = {
      providers: {
        elevenlabs: {
          apiKey: TTS_KEY_REF,
        },
      },
    };
    const context = createContext();

    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "agents.list.0.tts",
      defaults: undefined,
      context,
      active: false,
      inactiveReason: "agent is disabled.",
    });

    expect(context.assignments).toEqual([]);
    expect(context.warnings).toMatchObject([
      {
        code: "SECRETS_REF_IGNORED_INACTIVE_SURFACE",
        path: "agents.list.0.tts.providers.elevenlabs.apiKey",
      },
    ]);
    expect(tts.providers.elevenlabs.apiKey).toEqual(TTS_KEY_REF);
  });

  it("collects SecretRefs from persona-level TTS provider overrides", () => {
    const tts: Record<string, unknown> = {
      personas: {
        narrator: {
          label: "Narrator",
          providers: {
            elevenlabs: { apiKey: envRef("NARRATOR_ELEVENLABS_KEY") },
          },
        },
      },
    };
    const context = createContext();
    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "messages.tts",
      defaults: undefined,
      context,
    });
    expect(context.assignments.map((a) => a.path)).toEqual([
      "messages.tts.personas.narrator.providers.elevenlabs.apiKey",
    ]);
    expect(context.assignments[0]).toMatchObject({
      ownerKind: "capability",
      ownerId: "tts",
      requiredForGateway: false,
      disposition: "isolate",
    });
  });

  it("collects SecretRefs from both top-level and persona-level providers", () => {
    const tts: Record<string, unknown> = {
      providers: {
        openai: { apiKey: envRef("TTS_OPENAI_KEY") },
      },
      personas: {
        narrator: {
          providers: {
            elevenlabs: { apiKey: envRef("NARRATOR_ELEVENLABS_KEY") },
          },
        },
        assistant: {
          providers: {
            openai: { apiKey: envRef("ASSISTANT_OPENAI_KEY") },
          },
        },
      },
    };
    const context = createContext();
    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "messages.tts",
      defaults: undefined,
      context,
    });
    expect(context.assignments.map((a) => a.path)).toEqual([
      "messages.tts.providers.openai.apiKey",
      "messages.tts.personas.narrator.providers.elevenlabs.apiKey",
      "messages.tts.personas.assistant.providers.openai.apiKey",
    ]);
  });

  it("skips personas without providers", () => {
    const tts: Record<string, unknown> = {
      personas: {
        narrator: {
          label: "Narrator",
          provider: "elevenlabs",
        },
      },
    };
    const context = createContext();
    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "messages.tts",
      defaults: undefined,
      context,
    });
    expect(context.assignments).toEqual([]);
  });

  it("collects persona refs with agent-level path prefix", () => {
    const tts: Record<string, unknown> = {
      personas: {
        narrator: {
          providers: {
            elevenlabs: { apiKey: envRef("AGENT_NARRATOR_KEY") },
          },
        },
      },
    };
    const context = createContext();
    collectTtsApiKeyAssignments({
      tts,
      pathPrefix: "agents.list.0.tts",
      defaults: undefined,
      context,
    });
    expect(context.assignments.map((a) => a.path)).toEqual([
      "agents.list.0.tts.personas.narrator.providers.elevenlabs.apiKey",
    ]);
  });
});
