import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

/** Normalized bounding box (0...1) within a screen's canvas or screenshot. */
export const FeatureRegionBoundsSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type FeatureRegionBounds = z.infer<typeof FeatureRegionBoundsSchema>;

/** A named UI component, region, or interaction concept inside a screen. */
export const FeatureTermSchema = z.strictObject({
  id: z.string().min(1).max(120),
  term: z.string().min(1).max(120),
  label: z.string().min(1).max(120).optional(),
  aliases: z.array(z.string().min(1).max(80)).max(16).optional(),
  category: z.string().min(1).max(60).optional(),
  summary: z.string().min(1).max(400),
  notes: z.string().max(1200).optional(),
  files: z.array(z.string().min(1).max(300)).max(24).optional(),
  symbols: z.array(z.string().min(1).max(120)).max(24).optional(),
  parentId: z.string().min(1).max(120).optional(),
  bounds: FeatureRegionBoundsSchema.optional(),
});
export type FeatureTerm = z.infer<typeof FeatureTermSchema>;

/** One view, window, or UI surface in the project's Feature Map. */
export const FeatureScreenSchema = z.strictObject({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  summary: z.string().max(400).optional(),
  screenshot: z.string().min(1).max(300).optional(),
  aspectRatio: z.number().min(0.3).max(4).optional(),
  terms: z.array(FeatureTermSchema).max(200),
});
export type FeatureScreen = z.infer<typeof FeatureScreenSchema>;

/** Project-local `.wivyn/feature-map.json` document. */
export const FeatureMapDocumentSchema = z.strictObject({
  version: z.literal(1),
  project: z.string().min(1).max(120).optional(),
  summary: z.string().max(500).optional(),
  updatedAt: z.string().max(64).optional(),
  screens: z.array(FeatureScreenSchema).max(64),
});
export type FeatureMapDocument = z.infer<typeof FeatureMapDocumentSchema>;

/** Result of loading a project's `.wivyn/feature-map.json`. */
export const FeatureMapResultSchema = z.strictObject({
  cwd: z.string().min(1).max(1024),
  exists: z.boolean(),
  path: z.string().min(1).max(1024),
  document: FeatureMapDocumentSchema.optional(),
  error: z.string().max(1000).optional(),
  /** Resolved absolute paths for each screen's verified screenshot image, keyed by screen.id. */
  resolvedScreenshots: z.record(z.string().min(1).max(120), z.string().min(1).max(1024)).optional(),
});
export type FeatureMapResult = z.infer<typeof FeatureMapResultSchema>;

/** Lightweight status summary for one project's Feature Map. */
export const FeatureMapSummarySchema = z.strictObject({
  cwd: z.string().min(1).max(1024),
  exists: z.boolean(),
  screenCount: z.number().int().min(0),
  termCount: z.number().int().min(0),
  updatedAt: z.string().max(64).optional(),
  error: z.string().max(1000).optional(),
});
export type FeatureMapSummary = z.infer<typeof FeatureMapSummarySchema>;

/** Project-local UI vocabulary & interactive anatomy maps (`.wivyn/feature-map.json`). */
export const featureMap = defineContract({
  name: 'feature-map',
  methods: {
    load: {
      input: z.strictObject({ cwd: z.string().min(1).max(1024) }),
      output: FeatureMapResultSchema,
    },
    list: {
      input: z.strictObject({ cwds: z.array(z.string().min(1).max(1024)).max(128) }),
      output: z.array(FeatureMapSummarySchema).max(128),
    },
  },
});
