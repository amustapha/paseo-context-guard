import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const autoActionSchema = z.enum(["off", "compact", "handoff_archive"]);
export type AutoAction = z.infer<typeof autoActionSchema>;

export const DEFAULT_SETTINGS = {
  warnContextTokens: 150_000,
  evictContextTokens: 250_000,
  warnCalls: 80,
  evictCalls: 120,
  includeBackgroundAgents: true,
  autoAction: "off" as AutoAction,
} as const;

export const contextGuardSettingsSchema = z.object({
  warnContextTokens: z
    .number()
    .int()
    .min(10_000)
    .max(2_000_000)
    .default(DEFAULT_SETTINGS.warnContextTokens),
  evictContextTokens: z
    .number()
    .int()
    .min(20_000)
    .max(2_000_000)
    .default(DEFAULT_SETTINGS.evictContextTokens),
  warnCalls: z.number().int().min(5).max(1_000).default(DEFAULT_SETTINGS.warnCalls),
  evictCalls: z.number().int().min(10).max(2_000).default(DEFAULT_SETTINGS.evictCalls),
  includeBackgroundAgents: z.boolean().default(DEFAULT_SETTINGS.includeBackgroundAgents),
  autoAction: autoActionSchema.default(DEFAULT_SETTINGS.autoAction),
});

export type ContextGuardSettings = z.infer<typeof contextGuardSettingsSchema>;

export const contextGuardSettings = defineSettings({
  id: "context-guard-settings",
  scope: "host",
  version: 1,
  schema: contextGuardSettingsSchema,
});
