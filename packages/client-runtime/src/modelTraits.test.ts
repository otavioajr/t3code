import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  getDisplayedProviderOptionDescriptors,
} from "./modelTraits.ts";

describe("buildTraitsTriggerDisplay", () => {
  it.each([
    { currentValue: undefined, defaultValue: undefined, value: null, label: "Thinking" },
    { currentValue: undefined, defaultValue: "high", value: "high", label: "High" },
    { currentValue: "low", defaultValue: undefined, value: "low", label: "Low" },
    { currentValue: "max", defaultValue: "high", value: "max", label: "Max" },
    { id: "effort", currentValue: undefined, defaultValue: undefined, value: null, label: "" },
  ])("labels Pi thinking without inventing a selection: $label ($value)", (input) => {
    const descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> = {
      id: input.id ?? "thinking",
      label: "Thinking",
      type: "select",
      options: ["low", "high", "max"].map((id) => ({
        id,
        label: id[0]!.toUpperCase() + id.slice(1),
        ...(id === input.defaultValue ? { isDefault: true } : {}),
      })),
      ...(input.currentValue ? { currentValue: input.currentValue } : {}),
    };

    expect(
      buildTraitsTriggerDisplay({
        descriptors: [descriptor],
        primarySelectDescriptorId: descriptor.id,
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe(input.label);
    expect(getDescriptorStringValue(descriptor)).toBe(input.value);
  });

  it("keeps the Fast indicator when a custom preset's tier labels are translated", () => {
    const display = buildTraitsTriggerDisplay({
      descriptors: [
        {
          id: "serviceTier",
          label: "Velocidad",
          type: "select",
          options: [
            { id: "default", label: "Estándar", isDefault: true },
            { id: "fast", label: "Rápido" },
          ],
          currentValue: "fast",
        },
      ],
      primarySelectDescriptorId: null,
      ultrathinkPromptControlled: false,
    });

    expect(display).toMatchObject({ label: "Rápido", speedIcon: "fast" });
  });
});

const descriptors = (ultracode: boolean): ReadonlyArray<ProviderOptionDescriptor> => [
  {
    id: "effort",
    label: "Effort",
    type: "select",
    options: [{ id: "high", label: "High", isDefault: true }],
    currentValue: "high",
  },
  { id: "ultracode", label: "Ultracode", type: "boolean", currentValue: ultracode },
  {
    id: "workflowSize",
    label: "Workflow size",
    type: "select",
    options: [
      { id: "auto", label: "Automatic", isDefault: true },
      { id: "small", label: "Small" },
    ],
    currentValue: "small",
  },
];

describe("workflow options", () => {
  it("are displayed only while Ultracode is on", () => {
    const ids = (on: boolean) =>
      getDisplayedProviderOptionDescriptors(descriptors(on)).map((descriptor) => descriptor.id);
    expect(ids(false)).toEqual(["effort", "ultracode"]);
    expect(ids(true)).toEqual(["effort", "ultracode", "workflowSize"]);
  });

  it("stay out of the trigger label", () => {
    const display = buildTraitsTriggerDisplay({
      descriptors: descriptors(true),
      primarySelectDescriptorId: "effort",
      ultrathinkPromptControlled: false,
    });
    expect(display.label).toBe("High · Ultracode");
  });
});
