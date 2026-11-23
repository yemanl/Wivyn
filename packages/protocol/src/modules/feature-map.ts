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

/** Normalized anchor point (0...1) where a precision anatomy leader line pins onto the surface. */
export const FeatureAnchorSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type FeatureAnchor = z.infer<typeof FeatureAnchorSchema>;

/** Logical viewport size (in points or CSS pixels) matching the captured screenshot. */
export const FeatureViewportSchema = z.strictObject({
  width: z.number().positive().max(16384),
  height: z.number().positive().max(16384),
});
export type FeatureViewport = z.infer<typeof FeatureViewportSchema>;

/** One structured technical specification or layout invariant (Apple Tech Specs style). */
export const FeatureSpecSchema = z.strictObject({
  label: z.string().min(1).max(60),
  value: z.string().min(1).max(240),
});
export type FeatureSpec = z.infer<typeof FeatureSpecSchema>;

/** One visual or interaction state/variant of a UI component. */
export const FeatureStateSchema = z.strictObject({
  name: z.string().min(1).max(60),
  trigger: z.string().min(1).max(160).optional(),
  visual: z.string().min(1).max(320),
  screenshot: z.string().min(1).max(300).optional(),
});
export type FeatureState = z.infer<typeof FeatureStateSchema>;

/** Structural role of a feature-map node in the anatomy hierarchy. */
export const FeatureNodeKindSchema = z.enum(['region', 'component', 'control', 'indicator', 'overlay']);
export type FeatureNodeKind = z.infer<typeof FeatureNodeKindSchema>;

/** Preferred margin side for an anatomy callout leader line. */
export const FeatureCalloutSideSchema = z.enum(['auto', 'left', 'right']);
export type FeatureCalloutSide = z.infer<typeof FeatureCalloutSideSchema>;

/** Semantic vector schematic archetype for resolution-independent architectural wireframe rendering. */
export const FeatureBlueprintSchema = z.enum([
  'titlebar',
  'sidebar',
  'search',
  'nav-list',
  'stream',
  'bubble',
  'trace',
  'prose',
  'diff-bar',
  'composer',
  'todo-strip',
  'input',
  'button',
  'icon-button',
  'pill',
  'segmented',
  'switch',
  'gauge',
  'timeline',
  'card-list',
  'card',
  'status-strip',
  'badge',
  'region',
]);
export type FeatureBlueprint = z.infer<typeof FeatureBlueprintSchema>;

/** A named UI component, region, or interaction concept inside a screen. */
export const FeatureTermSchema = z.strictObject({
  id: z.string().min(1).max(120),
  term: z.string().min(1).max(120),
  label: z.string().min(1).max(120).optional(),
  aliases: z.array(z.string().min(1).max(80)).max(16).optional(),
  kind: FeatureNodeKindSchema.optional(),
  blueprint: FeatureBlueprintSchema.optional(),
  category: z.string().min(1).max(60).optional(),
  summary: z.string().min(1).max(400),
  notes: z.string().max(1200).optional(),
  files: z.array(z.string().min(1).max(300)).max(24).optional(),
  symbols: z.array(z.string().min(1).max(120)).max(24).optional(),
  accessibilityIds: z.array(z.string().min(1).max(120)).max(16).optional(),
  parentId: z.string().min(1).max(120).optional(),
  bounds: FeatureRegionBoundsSchema.optional(),
  anchor: FeatureAnchorSchema.optional(),
  calloutSide: FeatureCalloutSideSchema.optional(),
  closeup: z.string().min(1).max(300).optional(),
  specs: z.array(FeatureSpecSchema).max(12).optional(),
  states: z.array(FeatureStateSchema).max(12).optional(),
});
export type FeatureTerm = z.infer<typeof FeatureTermSchema>;

/** One view, window, or UI surface in the project's Feature Map. */
export const FeatureScreenSchema = z.strictObject({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  summary: z.string().max(400).optional(),
  screenshot: z.string().min(1).max(300).optional(),
  darkScreenshot: z.string().min(1).max(300).optional(),
  aspectRatio: z.number().min(0.3).max(4).optional(),
  viewport: FeatureViewportSchema.optional(),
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

/** Live drift diagnostics computed when loading `.wivyn/feature-map.json`. */
export const FeatureMapDiagnosticsSchema = z.strictObject({
  missingFiles: z.array(z.string().min(1).max(300)).max(200),
  missingAssets: z.array(z.string().min(1).max(300)).max(200),
  orphanParents: z.array(z.string().min(1).max(120)).max(200),
});
export type FeatureMapDiagnostics = z.infer<typeof FeatureMapDiagnosticsSchema>;

/** Result of loading a project's `.wivyn/feature-map.json`. */
export const FeatureMapResultSchema = z.strictObject({
  cwd: z.string().min(1).max(1024),
  exists: z.boolean(),
  path: z.string().min(1).max(1024),
  document: FeatureMapDocumentSchema.optional(),
  error: z.string().max(1000).optional(),
  /** Resolved absolute paths for each screen's primary screenshot image, keyed by screen.id. */
  resolvedScreenshots: z.record(z.string().min(1).max(120), z.string().min(1).max(1024)).optional(),
  /** Resolved absolute paths for any verified image asset (screen, dark, closeup, state), keyed by raw relative path. */
  resolvedAssets: z.record(z.string().min(1).max(300), z.string().min(1).max(1024)).optional(),
  /** Live integrity diagnostics for referenced files, image assets, and hierarchy links. */
  diagnostics: FeatureMapDiagnosticsSchema.optional(),
});
export type FeatureMapResult = z.infer<typeof FeatureMapResultSchema>;

/** Lightweight status summary for one project's Feature Map. */
export const FeatureMapSummarySchema = z.strictObject({
  cwd: z.string().min(1).max(1024),
  exists: z.boolean(),
  screenCount: z.number().int().min(0),
  termCount: z.number().int().min(0),
  issueCount: z.number().int().min(0).optional(),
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
