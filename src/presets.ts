import type {
  CustomModeConfig,
  ModeAction,
  ModeDelivery,
  ModeFlow,
  ModeHud,
  ModeTarget,
  PromptSlotConfig,
  SlotRole,
} from "./types.js";

export interface LoadoutDefinition {
  id: string;
  name: string;
  description: string;
  loadout: (sourceLang?: string, explainLang?: string) => CustomModeConfig;
}

export const MODE_DELIVERY_DEFAULTS: Record<
  ModeDelivery,
  { flow: ModeFlow; action: ModeAction; hud: ModeHud; target: ModeTarget }
> = {
  hud: { flow: "translate", action: "pass-through", hud: "tree", target: "agent" },
  editor: { flow: "rewrite", action: "transform", hud: "preview", target: "agent" },
  clipboard: { flow: "rewrite", action: "transform", hud: "tree", target: "clipboard" },
};

export const VOCAB_INSTRUCTION =
  "Extract 2-3 high-value ${targetLang} technical expressions with concise ${explainLang} glosses.";

export const makeSlot = (
  id: string,
  label: string,
  role: SlotRole,
  instruction: string
): PromptSlotConfig => ({ id, label, role, instruction, enabled: true });

export function getDefaultCompanionSlots(_sourceLang = "en"): PromptSlotConfig[] {
  return [
    makeSlot("source", "Source", "source", "Original user message."),
    makeSlot(
      "spoken",
      "Spoken",
      "translation",
      "Natural, idiomatic spoken ${targetLang} for real-time team collaboration and peer discussions."
    ),
    makeSlot(
      "written",
      "Written",
      "translation",
      "Clear, precise written ${targetLang} for technical documentation, proposals, and reviews. Active and professional."
    ),
    makeSlot(
      "vocab",
      "Vocab",
      "vocab",
      "Extract 2-4 high-value ${targetLang} collocations or technical idioms with concise ${explainLang} glosses."
    ),
  ];
}

export function getDefaultDirectSlots(_sourceLang = "en"): PromptSlotConfig[] {
  return [
    makeSlot(
      "direct",
      "Spec",
      "rewrite",
      "Target Language: ${targetLang}. Rewrite the user's raw thought from ${sourceLang} into a high-signal engineering instruction for an AI coding agent. Open with an imperative verb, isolate the objective, preserve code tokens and file paths verbatim, and add explicit negative constraints when the user implies caution."
    ),
    makeSlot("vocab", "Vocab", "vocab", VOCAB_INSTRUCTION),
  ];
}

export function getDefaultFactoryModes(sourceLang = "en", _explainLang?: string): CustomModeConfig[] {
  return [
    {
      id: "companion",
      name: "Companion",
      description: "Pass-through with a bilingual tree: spoken, written, and vocab.",
      flow: "translate",
      action: "pass-through",
      hud: "tree",
      reasoning: "off",
      slots: getDefaultCompanionSlots(sourceLang),
      enabled: true,
    },
    {
      id: "direct",
      name: "Direct",
      description: "Transform the prompt into a clean technical instruction and dispatch it.",
      flow: "translate",
      action: "transform",
      hud: "preview",
      reasoning: "off",
      slots: getDefaultDirectSlots(sourceLang),
      enabled: true,
    },
  ];
}

const TARGET_PREFIX = "Target Language: ${targetLang}.";
const PRESET_MODES: CustomModeConfig[] = [
  {
    id: "spec",
    name: "Spec Compiler",
    description: "Brain-dump to structured engineering spec.",
    flow: "translate",
    action: "transform",
    hud: "preview",
    target: "agent",
    reasoning: "low",
    killList: ["make it fast", "handle errors properly", "delve", "seamless", "robust"],
    slots: [
      makeSlot(
        "spec",
        "Spec",
        "rewrite",
        `${TARGET_PREFIX} Restructure the user's raw thoughts from \${sourceLang} into a structured specification with explicit sections: Objective, Constraints, Edge Cases, and Do Not Touch modules. Never invent unmentioned features.`
      ),
      makeSlot("vocab", "Arch Terms", "vocab", "Extract 2-3 architectural term mappings with concise ${explainLang} glosses."),
    ],
    enabled: true,
  },
  {
    id: "commit",
    name: "Commit Dehydrator",
    description: "Conventional commit messages from diff and intent.",
    flow: "translate",
    action: "transform",
    hud: "preview",
    target: "clipboard",
    reasoning: "off",
    contextAware: true,
    killList: ["enhance", "robust", "seamless", "streamline", "comprehensive", "This PR aims to", "in summary"],
    slots: [
      makeSlot(
        "commit",
        "Commit",
        "rewrite",
        `${TARGET_PREFIX} Produce strict Conventional Commits (e.g. 'fix(scope): ...'). The subject must be <= 72 characters and start with an imperative verb. The body states root cause and impact without filler.`
      ),
      makeSlot("vocab", "Git Verbs", "vocab", "Highlight the chosen imperative Git verb and its rationale in ${explainLang}."),
    ],
    enabled: true,
  },
  {
    id: "oss",
    name: "OSS Peer Comms",
    description: "Peer-level open-source communication.",
    flow: "translate",
    action: "transform",
    hud: "tree",
    target: "clipboard",
    reasoning: "off",
    killList: [
      "Sorry for my bad English",
      "Thank you so much for your kind review",
      "I would really appreciate it if",
      "delve",
    ],
    slots: [
      makeSlot(
        "peer_review",
        "Peer Comms",
        "rewrite",
        `${TARGET_PREFIX} Convert the user's critique from \${sourceLang} into objective, peer-level engineering communication. Drop self-deprecation and personal blame. Use natural maintainer idioms such as 'nit:', 'under contention', 'repro:'.`
      ),
      makeSlot("vocab", "Peer Idioms", "vocab", "Extract 1-2 diplomatic peer engineering expressions with ${explainLang} glosses."),
    ],
    enabled: true,
  },
  {
    id: "yap",
    name: "Indie Shipper",
    description: "Dense developer post for X and HN.",
    flow: "translate",
    action: "transform",
    hud: "tree",
    target: "clipboard",
    reasoning: "off",
    killList: ["Excited to announce", "Game-changer", "Revolutionize", "Unleash", "delve", "tapestry"],
    slots: [
      makeSlot(
        "post",
        "Post",
        "rewrite",
        `${TARGET_PREFIX} Write a cold, high-density developer post under 280 characters: pain -> what was built -> concrete mechanism. No emoji spam, no marketing hype.`
      ),
      makeSlot("vocab", "Dev Slang", "vocab", "Extract 1-2 authentic developer phrasing alternatives with ${explainLang} glosses."),
    ],
    enabled: true,
  },
];

export const PRESET_LOADOUTS: Record<string, LoadoutDefinition> = Object.fromEntries(
  PRESET_MODES.map((mode) => [
    mode.id,
    {
      id: mode.id,
      name: mode.name,
      description: mode.description || "",
      loadout: () => ({ ...mode, slots: mode.slots?.map((s) => ({ ...s })) }),
    },
  ])
);

export function getPresetLoadout(id: string, sourceLang = "en", explainLang?: string): CustomModeConfig | null {
  const normId = (id || "").trim().toLowerCase();
  if (normId === "companion" || normId === "direct") {
    const factory = getDefaultFactoryModes(sourceLang, explainLang).find((m) => m.id === normId);
    return factory ? { ...factory, enabled: true } : null;
  }
  const found = PRESET_LOADOUTS[normId];
  return found ? found.loadout(sourceLang, explainLang) : null;
}

export function listPresetLoadouts(): LoadoutDefinition[] {
  return Object.values(PRESET_LOADOUTS);
}
