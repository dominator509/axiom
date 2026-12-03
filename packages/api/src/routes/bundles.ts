// ─── Content bundles (F-36/F-37, L3.0) — real DB CRUD + lifecycle ───
// state machine: generated/hold → approved → scheduled → publishing → published
// approve/revise/reject transitions are audited (LBI-08) and ToS-gated
// (LBI-11: only a complete passing report can reach approval).

import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { boundedJsonValidator as zValidator } from '../bounded-json-validator.js';
import { sql, eq, and, desc } from 'drizzle-orm';
import {
  schema,
  getPublishingConsentStatus,
  consentRequirementMessage,
  getTosScanState,
  tosScanSnapshotDigest,
} from '@axiom/db';
import type { CaptionGuidanceReceipt } from '@axiom/db/schema';
import type { AppBindings } from '../index.js';
import {
  withOrgContext,
  modelOrgId,
  requireOrg,
  writeAudit,
  apiError,
  statusTitle,
  tosApprovalFailure,
  resolvePublishConnections,
} from './helpers.js';
import { parseCursor, cursorLt, nextCursor } from '../contract.js';
import { asPlatform, enqueueJob, resolveCapabilities } from '@axiom/worker';
import type { Platform } from '@axiom/core';
import { queueBundleRevision } from '../bundle-revision.js';
import { assetPreview } from '../asset-preview.js';
import { isScopedHumanRole, modelAccessCondition } from '../model-access.js';
import { reviewedVideoReport, videoReviewRequest } from '../video-review.js';
import { readVerifiedGuidance, sameGuidanceProvenance } from '../variant-guidance.js';
import { createObjectStorage } from '@axiom/llm-gateway';

const router = new Hono<AppBindings>();

const createBundleSchema = z.object({
  modelId: z.string().uuid(),
  assetId: z.string().uuid().optional(),
  variantId: z.string().uuid().optional(),
  assignmentId: z.string().uuid().optional(),
  variantCaption: z.object({ platform: z.string().min(1).max(50), text: z.string().trim().min(1).max(10000) }).strict().optional(),
  captions: z.record(z.string(), z.string()).default({}),
  hashtags: z.array(z.string()).default([]),
  scheduleRequest: z.object({ platform: z.string().min(1).max(30), scheduledAt: z.string().datetime() }).strict().optional(),
}).refine(body => !body.scheduleRequest || Date.parse(body.scheduleRequest.scheduledAt) > Date.now(),
  { message: 'Requested schedule must be in the future' });

const approveBundleSchema = z.object({
  revisionId: z.string().uuid().optional(),
  platforms: z.array(z.string().min(1)).min(1),
  slot: z.string().datetime().optional(),
  connectionIds: z.record(z.string().min(1), z.string().uuid()).default({}),
  providerOptions: z.object({ tiktokDeliveryMode: z.enum(['direct', 'draft']).optional() }).strict().optional(),
}).superRefine((value, context) => {
  if (value.providerOptions?.tiktokDeliveryMode && !value.platforms.includes('tiktok')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['providerOptions'], message: 'TikTok delivery options require TikTok to be selected' });
  }
});

const reviseBundleSchema = z.object({
  revisionId: z.string().uuid().optional(),
  instructions: z.string().trim().min(1).max(2000),
});

const rejectBundleSchema = z.object({ revisionId: z.string().uuid().optional() });

const tosRescanSchema = z.object({
  modelId: z.string().uuid(),
  assetId: z.string().uuid(),
  expectedRevisionId: z.string().uuid().nullable(),
}).strict();

type PublishIntent = {
  action: 'schedule' | 'publish';
  platform: string;
  scheduledAt: string | null;
};

function parsePublishIntent(value: unknown): PublishIntent | null {
  if (!value || typeof value !== 'object') return null;
  const intent = value as Record<string, unknown>;
  if (intent.action !== 'schedule' && intent.action !== 'publish') return null;
  if (typeof intent.platform !== 'string' || intent.platform.length === 0) return null;
  if (intent.scheduledAt !== null && typeof intent.scheduledAt !== 'string') return null;
  return {
    action: intent.action,
    platform: intent.platform,
    scheduledAt: intent.scheduledAt,
  };
}

// GET /api/v1/bundles/:id — bundle detail + variants + ToS scores
router.get('/:id', async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const { id } = c.req.param();

  const result = await withOrgContext(orgId, async (tx) => {
    const rows = await tx
      .select()
      .from(schema.contentBundle)
      .where(and(eq(schema.contentBundle.id, id), eq(schema.contentBundle.orgId, orgId), modelAccessCondition(c.get('role'), orgId, c.get('userId'), schema.contentBundle.modelId)))
      .limit(1);
    if (!rows[0]) return null;
    if (rows[0].assetId && rows[0].tosReport?.verdict === 'pending') {
      return { data: rows[0], scanFailed: (await getTosScanState(tx, orgId, id)) === 'failed' };
    }
    if (rows[0].assetId || !['generated', 'hold'].includes(rows[0].state)) return { data: rows[0] };
    // A bundle row alone cannot tell the dashboard whether media.generate is
    // waiting for a worker, running, or terminally failed. Return only bounded
    // queue metadata; never expose provider/worker last_error text here.
    const [job] = await tx.select({
      state: schema.job.state,
      attempts: schema.job.attempts,
      maxAttempts: schema.job.maxAttempts,
      runAfter: schema.job.runAfter,
      lockedAt: schema.job.lockedAt,
      startedAt: schema.job.startedAt,
      createdAt: schema.job.createdAt,
    }).from(schema.job).where(and(
      eq(schema.job.orgId, orgId),
      eq(schema.job.kind, 'media.generate'),
      sql`${schema.job.payload}->>'bundleId' = ${id}`,
    )).orderBy(desc(schema.job.createdAt), desc(schema.job.id)).limit(1);
    const generationJob = job ? {
      state: job.state,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      ageSeconds: (() => {
        // Lease heartbeats refresh lockedAt; they must not reset elapsed run time.
        // Retain the lease/creation fallback for legacy jobs without startedAt.
        const reference = job.state === 'ready' ? job.runAfter
          : job.state === 'running' ? job.startedAt ?? job.lockedAt ?? job.createdAt : null;
        return reference instanceof Date ? Math.max(0, Math.floor((Date.now() - reference.getTime()) / 1000)) : 0;
      })(),
    } : null;
    if (rows[0].state === 'hold') return { data: rows[0], generationJob };
    const settings = await tx.select({ publishingEnabled: schema.orgSettings.publishingEnabled })
      .from(schema.orgSettings).where(eq(schema.orgSettings.orgId, orgId)).limit(1);
    // Same fail-closed interpretation as the worker; this is a snapshot, not
    // a claim that a worker is running or that a generation was dispatched.
    return { data: rows[0], generationPaused: settings[0]?.publishingEnabled !== true, generationJob };
  });
  if (!result) return apiError(c, 404, statusTitle(404), 'bundle not found');
  return c.json(result);
});

// POST /api/v1/bundles/:id/tos-rescan — explicitly retry only a failed saved-asset scan.
router.post('/:id/tos-rescan', zValidator('json', tosRescanSchema), async (c) => {
  const orgId = requireOrg(c);
  const userId = c.get('userId');
  if (!orgId || !userId) return apiError(c, 401, statusTitle(401), 'authentication required');
  const role = c.get('role');
  if (!['owner', 'manager', 'operator'].includes(role ?? ''))
    return apiError(c, 403, statusTitle(403), 'ToS rescans require an operator role');
  const id = z.string().uuid().safeParse(c.req.param('id'));
  if (!id.success) return apiError(c, 400, statusTitle(400), 'invalid bundle id');
  const input = c.req.valid('json');

  const result = await withOrgContext(orgId, async (tx) => {
    const [bundle] = await tx.select().from(schema.contentBundle).where(and(
      eq(schema.contentBundle.id, id.data),
      eq(schema.contentBundle.orgId, orgId),
      modelAccessCondition(role, orgId, userId, schema.contentBundle.modelId),
    )).limit(1).for('update');
    if (!bundle || bundle.orgId !== orgId) return { status: 404 as const, error: 'bundle not found' };
    if (bundle.modelId !== input.modelId) return { status: 404 as const, error: 'bundle not found' };
    if (!['generated', 'hold'].includes(bundle.state) || bundle.assetId !== input.assetId)
      return { status: 409 as const, error: 'saved media or reviewable bundle state changed; reload before rescanning' };

    const currentReport = (bundle.tosReport && typeof bundle.tosReport === 'object'
      ? bundle.tosReport : {}) as Record<string, unknown>;
    const revisionId = typeof currentReport.revisionId === 'string' ? currentReport.revisionId : null;
    if (currentReport.verdict !== 'pending' || revisionId !== input.expectedRevisionId)
      return { status: 409 as const, error: 'scan or caption revision changed; reload before rescanning' };

    const [asset] = await tx.select({
      id: schema.asset.id, orgId: schema.asset.orgId, modelId: schema.asset.modelId,
      kind: schema.asset.kind, sha256: schema.asset.sha256,
    }).from(schema.asset).where(and(
      eq(schema.asset.id, input.assetId),
      eq(schema.asset.orgId, orgId),
      eq(schema.asset.modelId, input.modelId),
    )).limit(1).for('share');
    const assetSha256 = asset?.sha256 ? Buffer.from(asset.sha256).toString('hex') : '';
    if (!asset || asset.id !== input.assetId || asset.orgId !== orgId || asset.modelId !== input.modelId
      || !['image', 'video'].includes(asset.kind) || !/^[0-9a-f]{64}$/i.test(assetSha256))
      return { status: 409 as const, error: 'saved media changed or is unavailable; reload before rescanning' };

    const scanJobs: Array<{
      id: string;
      state: string;
      attempts: number;
      lastError: string | null;
      lockedBy: string | null;
      lockedAt: Date | null;
    }> = await tx.select({
      id: schema.job.id, state: schema.job.state, attempts: schema.job.attempts,
      lastError: schema.job.lastError, lockedBy: schema.job.lockedBy, lockedAt: schema.job.lockedAt,
    }).from(schema.job).where(and(
      eq(schema.job.orgId, orgId),
      eq(schema.job.kind, 'tos.scan'),
      sql`${schema.job.payload} ->> 'bundleId' = ${bundle.id}`,
    )).orderBy(desc(schema.job.createdAt), desc(schema.job.id)).for('update');
    const prior = scanJobs[0];
    if (!prior) return { status: 409 as const, error: 'no failed ToS scan is available to retry' };
    if (scanJobs.some((job) => job.state === 'running'
      || (job.state === 'ready' && job.attempts === 0)))
      return { status: 409 as const, error: 'a ToS scan is already queued or running' };
    if (scanJobs.some((job) => job.id !== prior.id && job.state === 'ready'))
      return { status: 409 as const, error: 'another ToS scan must be reconciled before retrying' };
    const retryable = (prior.state === 'ready' && prior.attempts > 0 && Boolean(prior.lastError)
      && !prior.lockedBy && !prior.lockedAt)
      || ((prior.state === 'failed' || prior.state === 'dead') && prior.attempts > 0 && Boolean(prior.lastError));
    if (!retryable) return { status: 409 as const, error: 'latest ToS scan is not in a retryable failed state' };

    const captions = (bundle.captions as Record<string, string> | null) ?? {};
    const hashtags = (bundle.hashtags as string[] | null) ?? [];
    if (Object.keys(captions).length === 0 || Object.values(captions).some(value => typeof value !== 'string'))
      return { status: 409 as const, error: 'bundle captions are unavailable; reload before rescanning' };
    const contentDigest = tosScanSnapshotDigest({
      orgId, bundleId: bundle.id, modelId: bundle.modelId, assetId: input.assetId,
      assetSha256, revisionId, captions, hashtags,
    });
    const requestId = randomUUID();
    const scanJobId = randomUUID();
    const queued = await enqueueJob(tx, {
      id: scanJobId, orgId, queue: 'tos', kind: 'tos.scan',
      payload: {
        bundleId: bundle.id, rescanRequestId: requestId, rescanJobId: scanJobId,
        retryOfJobId: prior.id, assetId: input.assetId, assetSha256, revisionId, contentDigest,
      },
      dedupeParts: ['tos.rescan', bundle.id, requestId],
    });
    if (!queued || queued.id !== scanJobId)
      return { status: 409 as const, error: 'rescan could not be reserved; reload before trying again' };
    if (prior.state === 'ready') {
      const retired = await tx.update(schema.job).set({
        state: 'dead', lockedBy: null, lockedAt: null, completedAt: new Date(),
      }).where(and(eq(schema.job.id, prior.id), eq(schema.job.orgId, orgId), eq(schema.job.state, 'ready')))
        .returning({ id: schema.job.id });
      if (retired.length !== 1) throw new Error('ToS scan changed while the rescan was being reserved');
    }
    const requestedAt = new Date().toISOString();
    const rescan = {
      requestId, jobId: scanJobId, retryOfJobId: prior.id, assetId: input.assetId,
      assetSha256, revisionId, contentDigest, state: 'queued', requestedAt,
    };
    await tx.update(schema.contentBundle).set({
      tosReport: {
        ...currentReport, verdict: 'pending', scores: [], reasons: [],
        videoScan: null, thumbnail_features: null, decisionSource: null, humanReview: null, rescan,
      },
      updatedAt: new Date(),
    }).where(and(eq(schema.contentBundle.id, bundle.id), eq(schema.contentBundle.orgId, orgId)));
    await writeAudit(tx, orgId, userId, 'bundle.tos-rescan.requested', bundle.id, {
      requestId, scanJobId, retryOfJobId: prior.id, assetId: input.assetId,
      assetSha256, revisionId, contentDigest, priorAttempts: prior.attempts,
    });
    return { status: 202 as const, data: {
      bundleId: bundle.id, modelId: bundle.modelId, scanJobId, requestId,
      state: 'queued', approvalBlocked: true,
    } };
  });
  if (result.status !== 202) return apiError(c, result.status, statusTitle(result.status), result.error);
  return c.json({ data: result.data }, 202);
});

// Authenticated browser media delivery; no storage path is returned to clients.
router.get('/:id/media', async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const id = z.string().uuid().safeParse(c.req.param('id'));
  if (!id.success) return apiError(c, 400, statusTitle(400), 'invalid bundle id');
  const asset = await withOrgContext(orgId, async (tx) => {
    const [bundle] = await tx.select().from(schema.contentBundle)
      .where(and(eq(schema.contentBundle.id, id.data), eq(schema.contentBundle.orgId, orgId), modelAccessCondition(c.get('role'), orgId, c.get('userId'), schema.contentBundle.modelId))).limit(1);
    if (!bundle?.assetId || bundle.orgId !== orgId) return null;
    const [row] = await tx.select().from(schema.asset).where(and(
      eq(schema.asset.id, bundle.assetId), eq(schema.asset.orgId, orgId), eq(schema.asset.modelId, bundle.modelId),
    )).limit(1);
    return row?.orgId === orgId && row.modelId === bundle.modelId && row.id === bundle.assetId ? row : null;
  });
  if (!asset) return apiError(c, 404, statusTitle(404), 'media unavailable');
  try {
    const mediaRoot = process.env.AXIOM_MEDIA_ROOT ?? 'var/media';
    const storage = c.get('userId') ? createObjectStorage({ userId: c.get('userId')!, orgId }, mediaRoot) : undefined;
    return await assetPreview(asset, c.req.raw, mediaRoot, { orgId, modelId: asset.modelId }, storage);
  } catch {
    // Filesystem errors must never reveal paths or asset metadata.
    return apiError(c, 404, statusTitle(404), 'media unavailable');
  }
});

// Separate, explicit compliance decision. This neither schedules nor publishes.
router.post('/:id/video-review', zValidator('json', videoReviewRequest), async (c) => {
  const orgId = requireOrg(c);
  const userId = c.get('userId');
  if (!orgId || !userId) return apiError(c, 401, statusTitle(401), 'authentication required');
  const id = z.string().uuid().safeParse(c.req.param('id'));
  if (!id.success) return apiError(c, 400, statusTitle(400), 'invalid bundle id');
  const input = c.req.valid('json');
  const result = await withOrgContext(orgId, async (tx) => {
    const [bundle] = await tx.select().from(schema.contentBundle).where(and(
      eq(schema.contentBundle.id, id.data), eq(schema.contentBundle.orgId, orgId),
    )).limit(1).for('update');
    if (!bundle || bundle.orgId !== orgId) return { status: 404 as const, error: 'bundle not found' };
    if (!['generated', 'hold'].includes(bundle.state) || !bundle.assetId
      || await getTosScanState(tx, orgId, bundle.id) !== 'completed')
      return { status: 409 as const, error: 'A completed video scan on a reviewable bundle is required' };
    const [asset] = await tx.select().from(schema.asset).where(and(
      eq(schema.asset.id, bundle.assetId), eq(schema.asset.orgId, orgId), eq(schema.asset.modelId, bundle.modelId),
    )).limit(1).for('share');
    if (!asset || asset.id !== bundle.assetId || asset.orgId !== orgId || asset.modelId !== bundle.modelId
      || asset.kind !== 'video' || asset.mimeType !== 'video/mp4')
      return { status: 409 as const, error: 'Video asset unavailable' };
    let report;
    try {
      report = reviewedVideoReport(bundle, Buffer.from(asset.sha256).toString('hex'), input, userId, new Date());
      // Confirm that the bytes still match the scan, without delivering a body.
      await assetPreview(asset, new Request('http://internal/media', { method: 'HEAD', signal: c.req.raw.signal }),
        process.env.AXIOM_MEDIA_ROOT ?? 'var/media', { orgId, modelId: asset.modelId },
        c.get('userId') ? createObjectStorage({ userId: c.get('userId')!, orgId }, process.env.AXIOM_MEDIA_ROOT ?? 'var/media') : undefined);
    } catch {
      return { status: 409 as const, error: 'Video review could not be accepted: refresh and check the current scan and media' };
    }
    await tx.update(schema.contentBundle).set({ tosReport: report, updatedAt: new Date() }).where(and(
      eq(schema.contentBundle.id, bundle.id), eq(schema.contentBundle.orgId, orgId),
    ));
    await writeAudit(tx, orgId, userId, 'bundle.video-review', bundle.id, report.humanReview);
    return { status: 200 as const, data: { id: bundle.id, tosReport: report } };
  });
  if (result.status !== 200) return apiError(c, result.status, statusTitle(result.status), result.error);
  return c.json({ data: result.data });
});

// POST /api/v1/bundles — create a generated bundle (from generator pipeline)
router.post('/', zValidator('json', createBundleSchema), async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const body = c.req.valid('json');
  const userId = c.get('userId') ?? 'system';
  if (body.assignmentId && !body.variantId) return apiError(c, 400, statusTitle(400), 'Assignment review requires its variant');
  if (body.variantCaption && !body.variantId) return apiError(c, 400, statusTitle(400), 'Variant caption requires a variant');
  if (body.variantId && (body.assetId || Object.keys(body.captions).length || body.hashtags.length))
    return apiError(c, 400, statusTitle(400), 'Variant review uses the saved copy and media; overrides are not accepted');
  if (body.assetId) {
    const entries = Object.entries(body.captions);
    if (!entries.length || entries.length > 11 || entries.some(([, caption]) => !caption.trim() || caption.length > 10_000)
      || body.hashtags.length > 100 || body.hashtags.some(tag => tag.length > 100))
      return apiError(c, 400, statusTitle(400), 'Saved media requires bounded captions for at least one platform');
    try { entries.forEach(([platform]) => asPlatform(platform)); }
    catch { return apiError(c, 400, statusTitle(400), 'Unsupported target platform'); }
  }

  const inserted = await withOrgContext(orgId, async (tx) => {
    let bundleCaptionGuidance: Record<string, CaptionGuidanceReceipt> = {};
    if ((await modelOrgId(tx, body.modelId)) !== orgId) return null;
    if (isScopedHumanRole(c.get('role'))) {
      const [assigned] = await tx.select({ id: schema.modelProfile.id }).from(schema.modelProfile).where(and(
        eq(schema.modelProfile.id, body.modelId), eq(schema.modelProfile.orgId, orgId),
        modelAccessCondition(c.get('role'), orgId, userId),
      )).limit(1);
      if (!assigned) return null;
    }
    let assignmentPlatform: string | undefined;
    if (body.assignmentId) {
      const a = schema.variantExperimentAssignment, e = schema.variantExperiment;
      const [lookup] = await tx.select({ experimentId: a.experimentId }).from(a).where(and(eq(a.id, body.assignmentId), eq(a.orgId, orgId))).limit(1);
      if (!lookup) return null;
      const [experiment] = await tx.select().from(e).where(and(eq(e.id, lookup.experimentId), eq(e.orgId, orgId), eq(e.modelId, body.modelId))).limit(1).for('share');
      if (!experiment) return null;
      const [assignment] = await tx.select().from(a).where(and(eq(a.id, body.assignmentId), eq(a.orgId, orgId), eq(a.experimentId, experiment.id))).limit(1).for('update');
      if (!assignment || assignment.variantId !== body.variantId || !experiment.variantIds.includes(body.variantId)) return null;
      if (assignment.reviewBundleId) {
        const [existing] = await tx.select().from(schema.contentBundle).where(and(eq(schema.contentBundle.id, assignment.reviewBundleId), eq(schema.contentBundle.orgId, orgId), eq(schema.contentBundle.modelId, body.modelId))).limit(1);
        return existing ?? null;
      }
      if (!['running', 'paused'].includes(experiment.status)) return null;
      assignmentPlatform = experiment.platform;
    }
    if (body.variantId) {
      const [variant] = await tx.select({ id: schema.assetVariant.id, assetId: schema.assetVariant.assetId, outputAssetId: schema.assetVariant.outputAssetId,
        variantType: schema.assetVariant.variantType, settings: schema.assetVariant.settings,
      }).from(schema.assetVariant).innerJoin(schema.asset, eq(schema.asset.id, schema.assetVariant.assetId)).where(and(
        eq(schema.assetVariant.id, body.variantId), eq(schema.assetVariant.orgId, orgId),
        eq(schema.asset.orgId, orgId), eq(schema.asset.modelId, body.modelId),
      )).limit(1).for('share');
      if (!variant || !variant.outputAssetId) return null;
      const isCopy = ['caption', 'teaser'].includes(variant.variantType);
      if (isCopy && body.variantCaption) return null;
      if (!isCopy && !['crop', 'image_clip', 'image_resize', 'video_clip', 'video_transcode'].includes(variant.variantType)) return null;
      const copy = z.object({ platform: z.string().min(1).max(50), text: z.string().trim().min(1).max(10000) }).safeParse(isCopy ? variant.settings?.copy : body.variantCaption);
      if (!copy.success) return null;
      if (assignmentPlatform && copy.data.platform !== assignmentPlatform) return null;
      try { asPlatform(copy.data.platform); } catch { return null; }
      body.assetId = variant.outputAssetId;
      body.captions = { [copy.data.platform]: copy.data.text };
      const rawGuidance = variant.settings && typeof variant.settings === 'object'
        ? (variant.settings as Record<string, unknown>).guidance
        : undefined;
      if (rawGuidance !== undefined) {
        if (!isCopy || !rawGuidance || typeof rawGuidance !== 'object') return { invalidGuidance: true as const };
        const sourceBundleId = (rawGuidance as Record<string, unknown>).sourceBundleId;
        const [sourceBundle] = typeof sourceBundleId === 'string' ? await tx.select({
          id: schema.contentBundle.id,
          sourceVariantId: schema.contentBundle.sourceVariantId,
          assetId: schema.contentBundle.assetId,
          captions: schema.contentBundle.captions,
          captionGuidance: schema.contentBundle.captionGuidance,
        }).from(schema.contentBundle).where(and(
          eq(schema.contentBundle.id, sourceBundleId),
          eq(schema.contentBundle.orgId, orgId),
          eq(schema.contentBundle.modelId, body.modelId),
          eq(schema.contentBundle.assetId, variant.assetId),
        )).limit(1) : [];
        const verified = sourceBundle && sourceBundle.assetId === variant.assetId ? readVerifiedGuidance(sourceBundle, copy.data.platform, copy.data.text) : null;
        if (!verified || !sameGuidanceProvenance(rawGuidance, verified.provenance)) return { invalidGuidance: true as const };
        bundleCaptionGuidance = { [copy.data.platform]: verified.receipt };
      }
    }
    if (body.scheduleRequest && !Object.hasOwn(body.captions, body.scheduleRequest.platform)) return null;
    if (body.assetId) {
      const [asset] = await tx.select().from(schema.asset).where(and(
        eq(schema.asset.id, body.assetId), eq(schema.asset.orgId, orgId), eq(schema.asset.modelId, body.modelId),
      )).limit(1).for('share');
      if (!asset || asset.id !== body.assetId || asset.orgId !== orgId || asset.modelId !== body.modelId
        || !['image/jpeg', 'image/png', 'video/mp4'].includes(asset.mimeType)) return null;
      try {
        await assetPreview(asset, new Request('http://internal/media', { method: 'HEAD', signal: c.req.raw.signal }),
          process.env.AXIOM_MEDIA_ROOT ?? 'var/media', { orgId, modelId: asset.modelId },
          c.get('userId') ? createObjectStorage({ userId: c.get('userId')!, orgId }, process.env.AXIOM_MEDIA_ROOT ?? 'var/media') : undefined);
      } catch { return null; }
    }
    const [row] = await tx
      .insert(schema.contentBundle)
      .values({
        orgId,
        modelId: body.modelId,
        assetId: body.assetId,
        sourceVariantId: body.variantId,
        publishIntent: body.scheduleRequest ? { action: 'schedule', platform: body.scheduleRequest.platform, scheduledAt: body.scheduleRequest.scheduledAt } : null,
        captions: body.captions,
        captionGuidance: bundleCaptionGuidance,
        hashtags: body.hashtags,
        // Compliance reports are produced by the trusted generation/worker
        // path. Never accept a browser-supplied report as an approval input.
        tosReport: body.assetId ? { verdict: 'pending', scores: [], reasons: ['Saved media and captions await a fresh ToS scan'] } : null,
        state: 'generated',
      })
      .returning();
    if (body.assignmentId) await tx.update(schema.variantExperimentAssignment).set({ reviewBundleId: row.id }).where(and(
      eq(schema.variantExperimentAssignment.id, body.assignmentId), eq(schema.variantExperimentAssignment.orgId, orgId),
    ));
    await writeAudit(tx, orgId, userId, 'bundle.create', row.id, {
      modelId: body.modelId,
      assetId: body.assetId,
      sourceVariantId: body.variantId,
      state: 'generated',
    });
    if (body.assetId) await enqueueJob(tx, { orgId, queue: 'tos', kind: 'tos.scan',
      payload: { bundleId: row.id }, dedupeParts: ['tos.scan', row.id] });
    return row;
  });
  if (inserted && 'invalidGuidance' in inserted) return apiError(c, 409, statusTitle(409), 'Variant guidance could not be re-verified against the source bundle');
  if (!inserted) return apiError(c, 404, statusTitle(404), 'Model or saved media unavailable; review requires JPEG, PNG or MP4');
  return c.json({ data: inserted }, 201);
});

// POST /api/v1/bundles/:id/approve — ToS-gated approval (LBI-11)
router.post('/:id/approve', zValidator('json', approveBundleSchema), async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const { id } = c.req.param();
  const body = c.req.valid('json');
  const userId = c.get('userId') ?? 'system';

  const platforms: Platform[] = [];
  const seenPlatforms = new Set<string>();
  for (const requestedPlatform of body.platforms) {
    let platform: Platform;
    try {
      platform = asPlatform(requestedPlatform);
    } catch {
      return apiError(
        c,
        400,
        statusTitle(400),
        `unsupported target platform '${requestedPlatform}'`,
      );
    }
    if (seenPlatforms.has(platform)) {
      return apiError(c, 400, statusTitle(400), `duplicate target platform '${platform}'`);
    }
    seenPlatforms.add(platform);
    platforms.push(platform);
  }

  const result = await withOrgContext(orgId, async (tx) => {
    const rows = await tx
      .select()
      .from(schema.contentBundle)
      .where(and(eq(schema.contentBundle.id, id), eq(schema.contentBundle.orgId, orgId)))
      .limit(1)
      .for('update');
    if (rows.length === 0) return { status: 404 as const, data: null };
    const bundle = rows[0];
    if ((bundle.tosReport?.revisionId ?? null) !== (body.revisionId ?? null)) {
      return {
        status: 409 as const,
        error: 'bundle revision changed; refresh and review the latest content before approval',
      };
    }
    if (bundle.state !== 'generated' && bundle.state !== 'hold') {
      return {
        status: 409 as const,
        error: `bundle is already ${bundle.state}; only generated or held bundles can be approved`,
      };
    }

    // ToS gate: every requested destination needs exactly one trusted passing
    // score. Missing, review, block, and malformed reports all fail closed.
    const tosFailure = tosApprovalFailure(bundle.tosReport, platforms);
    if (tosFailure) return { status: 409 as const, error: tosFailure };

    for (const platform of platforms) {
      const consent = await getPublishingConsentStatus(tx, orgId, bundle.modelId, platform);
      if (!consent.ok) {
        return {
          status: 409 as const,
          error: consentRequirementMessage(consent, platform),
        };
      }
    }

    // Generation currently creates prompt/caption bundles; it does not
    // create an asset row. Do not enqueue a publish job that the connector
    // will inevitably reject for missing media. Text-capable connectors can
    // still be approved without an asset; all others fail before mutation.
    if (!bundle.assetId) {
      for (const platform of platforms) {
        try {
          if (resolveCapabilities(platform).media.includes('text')) continue;
        } catch {
          return {
            status: 409 as const,
            error: `cannot resolve ${platform} capabilities; media requirement is unknown`,
          };
        }
        return {
          status: 409 as const,
          error: `bundle has no media asset; ${platform} requires media before approval`,
        };
      }
    }

    // The asset foreign key only proves that the referenced row exists; it
    // does not enforce the bundle's org/model ownership. Validate the full
    // publication asset contract before creating targets so approval cannot
    // enqueue a job that the worker will inevitably reject later.
    if (bundle.assetId) {
      const assets = await tx
        .select({ id: schema.asset.id, kind: schema.asset.kind })
        .from(schema.asset)
        .where(
          and(
            eq(schema.asset.id, bundle.assetId),
            eq(schema.asset.orgId, orgId),
            eq(schema.asset.modelId, bundle.modelId),
          ),
        )
        .limit(1);
      const asset = assets[0];
      if (!asset || (asset.kind !== 'image' && asset.kind !== 'video')) {
        return {
          status: 409 as const,
          error:
            'bundle references an unavailable or unsupported media asset; approval cannot continue',
        };
      }
      // Ownership and a passing scan do not prove that every destination can
      // publish this asset. Match the same capability contract used downstream
      // before committing an approval or any durable publishing work.
      for (const platform of platforms) {
        try {
          if (resolveCapabilities(platform).media.includes(asset.kind)) continue;
        } catch {
          return {
            status: 409 as const,
            error: `cannot resolve ${platform} capabilities; media support is unknown`,
          };
        }
        return {
          status: 409 as const,
          error: `${platform} does not support ${asset.kind} assets; approval cannot continue`,
        };
      }
    }

    const tosScanState = await getTosScanState(tx, orgId, id);
    if (tosScanState !== 'completed') {
      return {
        status: 409 as const,
        error:
          tosScanState === 'pending'
            ? 'ToS scan is still running; approval must wait for the scan to complete'
            : tosScanState === 'failed'
              ? 'ToS scan failed; approval is blocked until a successful scan is available'
              : 'ToS scan is missing; approval is blocked until the bundle is scanned',
      };
    }

    // MCP-created bundles keep their requested timing until approval. An
    // explicit dashboard slot always wins; otherwise publish requests become
    // immediate on approval and scheduled requests use their persisted slot.
    const publishIntent = parsePublishIntent(bundle.publishIntent);
    const immediateIntent = !body.slot && publishIntent?.action === 'publish';
    const slot = body.slot
      ? new Date(body.slot)
      : immediateIntent
        ? new Date()
        : publishIntent?.scheduledAt
          ? new Date(publishIntent.scheduledAt)
          : new Date(Date.now() + 3600_000);
    if (!immediateIntent && (Number.isNaN(slot.getTime()) || slot.getTime() <= Date.now())) {
      return {
        status: 400 as const,
        error: 'approval slot must be a valid future timestamp',
      };
    }

    const connectionResolution = await resolvePublishConnections(
      tx,
      orgId,
      bundle.modelId,
      platforms,
      body.connectionIds,
    );
    if ('error' in connectionResolution) {
      return { status: 409 as const, error: connectionResolution.error };
    }

    // Claim the approval transition before creating any downstream work. The
    // compare-and-set is the concurrency gate: if another operator changed
    // the bundle after the initial read, return a conflict without leaving
    // post targets or publish jobs behind in a transaction that did not win.
    const [updated] = await tx
      .update(schema.contentBundle)
      .set({ state: 'approved', updatedAt: new Date() })
      .where(
        and(
          eq(schema.contentBundle.id, id),
          eq(schema.contentBundle.orgId, orgId),
          eq(schema.contentBundle.state, bundle.state),
        ),
      )
      .returning();
    if (!updated) {
      return {
        status: 409 as const,
        error: 'bundle changed while approval was being applied; retry the action',
      };
    }

    // Create post_targets (per-platform) and durable publish jobs in the same
    // transaction as the winning state transition.
    for (const platform of platforms) {
      const [target] = await tx
        .insert(schema.postTarget)
        .values({
          orgId,
          bundleId: id,
          platform,
          connectionId: connectionResolution.connections.get(platform),
          scheduledFor: slot,
          state: 'pending',
          providerOptions: platform === 'tiktok' && body.providerOptions?.tiktokDeliveryMode
            ? { tiktokDeliveryMode: body.providerOptions.tiktokDeliveryMode }
            : {},
          remoteId: null,
          error: null,
          idemKey: Buffer.from(`${id}|${platform}|${slot.toISOString()}`),
        })
        .returning({ id: schema.postTarget.id });
      if (!target?.id) throw new Error(`bundle.approve: target insert returned no id`);

      // Approval is also the dashboard's scheduling action. Enqueue in the
      // same transaction as the target so a committed approval always has a
      // durable worker handoff, with duplicate taps collapsed by target ID.
      await enqueueJob(tx, {
        orgId,
        queue: 'publish',
        kind: 'publish.target',
        payload: { targetId: target.id },
        runAfter: slot,
        dedupeParts: ['publish.target', target.id],
      });
    }
    await writeAudit(tx, orgId, userId, 'bundle.approve', id, {
      platforms,
      connectionIds: Object.fromEntries(
        platforms.map((platform) => [platform, connectionResolution.connections.get(platform)]),
      ),
      providerOptions: body.providerOptions ?? {},
      slot: slot.toISOString(),
    });
    return { status: 200 as const, data: updated };
  });

  if (result.status === 404) return apiError(c, 404, statusTitle(404), 'bundle not found');
  if (result.status === 400)
    return apiError(c, 400, statusTitle(400), result.error ?? 'invalid slot');
  if (result.status === 409) return apiError(c, 409, statusTitle(409), result.error ?? 'conflict');
  return c.json({ data: result.data });
});

// Manual edits preserve the saved asset, but invalidate approval/review receipts.
// The revision compare-and-swap serializes against both editors and approvers.
router.patch('/:id/draft', zValidator('json', z.object({
  expectedRevisionId: z.string().uuid().nullable(),
  captions: z.record(z.string().min(1).max(30), z.string().trim().min(1).max(10000)),
  hashtags: z.array(z.string().max(100)).max(100),
  scheduleRequest: z.object({ platform: z.string().min(1).max(30), scheduledAt: z.string().datetime() }).strict().nullable(),
}).strict()), async c => {
  const orgId = requireOrg(c), userId = c.get('userId'), role = c.get('role');
  if (!orgId || !userId) return apiError(c, 401, statusTitle(401), 'authenticated workspace required');
  if (!['owner', 'manager', 'operator', 'content_creator'].includes(role ?? '')) return apiError(c, 403, statusTitle(403), 'draft editing is not available to this role');
  const id = z.string().uuid().safeParse(c.req.param('id'));
  if (!id.success) return apiError(c, 400, statusTitle(400), 'valid bundle required');
  const body = c.req.valid('json'), platforms = Object.keys(body.captions);
  if (!platforms.length || platforms.length > 11) return apiError(c, 400, statusTitle(400), 'one to eleven destination captions required');
  try { platforms.forEach(asPlatform); } catch { return apiError(c, 400, statusTitle(400), 'unsupported destination'); }
  if (body.scheduleRequest && (!platforms.includes(body.scheduleRequest.platform) || Date.parse(body.scheduleRequest.scheduledAt) <= Date.now()))
    return apiError(c, 400, statusTitle(400), 'schedule request requires a caption destination and future time');
  const result = await withOrgContext(orgId, async tx => {
    const [bundle] = await tx.select().from(schema.contentBundle).where(and(
      eq(schema.contentBundle.id, id.data), eq(schema.contentBundle.orgId, orgId),
      modelAccessCondition(role, orgId, userId, schema.contentBundle.modelId),
    )).limit(1).for('update');
    if (!bundle) return { status: 404 as const };
    if (!['generated', 'hold'].includes(bundle.state) || !bundle.assetId
      || (bundle.tosReport?.revisionId ?? null) !== body.expectedRevisionId) return { status: 409 as const };
    const [target] = await tx.select({ id: schema.postTarget.id }).from(schema.postTarget).where(and(
      eq(schema.postTarget.orgId, orgId), eq(schema.postTarget.bundleId, bundle.id),
    )).limit(1);
    if (target) return { status: 409 as const };
    const revisionId = randomUUID();
    const [updated] = await tx.update(schema.contentBundle).set({
      captions: body.captions, hashtags: body.hashtags,
      publishIntent: body.scheduleRequest ? { action: 'schedule', ...body.scheduleRequest } : null,
      state: 'generated', sourceVariantId: null,
      tosReport: { verdict: 'pending', revisionId }, updatedAt: new Date(),
    }).where(and(eq(schema.contentBundle.id, bundle.id), eq(schema.contentBundle.orgId, orgId))).returning();
    await enqueueJob(tx, { orgId, queue: 'content', kind: 'tos.scan', payload: { bundleId: bundle.id }, dedupeParts: ['tos.scan', bundle.id, revisionId] });
    await writeAudit(tx, orgId, userId, 'bundle.draft.edit', bundle.id, { revisionId, platforms, scheduleRequested: body.scheduleRequest !== null });
    return { status: 200 as const, data: updated };
  });
  if (result.status === 404) return apiError(c, 404, statusTitle(404), 'assigned bundle unavailable');
  if (result.status === 409) return apiError(c, 409, statusTitle(409), 'draft changed, lacks saved media or is already in publication; reload before editing');
  return c.json({ data: result.data });
});

// POST /api/v1/bundles/:id/revise — queue caption revision and a fresh ToS scan
router.post('/:id/revise', zValidator('json', reviseBundleSchema), async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const { id } = c.req.param();
  const body = c.req.valid('json');
  const userId = c.get('userId') ?? 'system';

  const result = await withOrgContext(orgId, async (tx) => {
    const current = await tx
      .select({
        id: schema.contentBundle.id,
        state: schema.contentBundle.state,
        tosReport: schema.contentBundle.tosReport,
      })
      .from(schema.contentBundle)
      .where(and(eq(schema.contentBundle.id, id), eq(schema.contentBundle.orgId, orgId)))
      .limit(1)
      .for('update');
    if (current.length === 0) return { status: 404 as const, data: null };
    if ((current[0].tosReport?.revisionId ?? null) !== (body.revisionId ?? null)) {
      return {
        status: 409 as const,
        error: 'bundle revision changed; refresh and review the latest content before revision',
      };
    }
    if (current[0].state !== 'generated' && current[0].state !== 'hold') {
      return {
        status: 409 as const,
        error: `bundle is already ${current[0].state}; only generated or held bundles can be revised`,
      };
    }

    const revised = await queueBundleRevision(
      tx,
      orgId,
      id,
      current[0].state,
      body.instructions,
      userId,
    );
    await writeAudit(tx, orgId, userId, 'bundle.revise', id, {
      instructions: body.instructions,
    });
    return { status: 200 as const, data: revised };
  });
  if (result.status === 404) return apiError(c, 404, statusTitle(404), 'bundle not found');
  if (result.status === 409) return apiError(c, 409, statusTitle(409), result.error ?? 'conflict');
  return c.json({ data: result.data });
});

// POST /api/v1/bundles/:id/reject
router.post('/:id/reject', zValidator('json', rejectBundleSchema), async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const { id } = c.req.param();
  const body = c.req.valid('json');
  const userId = c.get('userId') ?? 'system';

  const result = await withOrgContext(orgId, async (tx) => {
    const current = await tx
      .select({
        id: schema.contentBundle.id,
        state: schema.contentBundle.state,
        tosReport: schema.contentBundle.tosReport,
      })
      .from(schema.contentBundle)
      .where(and(eq(schema.contentBundle.id, id), eq(schema.contentBundle.orgId, orgId)))
      .limit(1)
      .for('update');
    if (current.length === 0) return { status: 404 as const, data: null };
    if ((current[0].tosReport?.revisionId ?? null) !== (body.revisionId ?? null)) {
      return {
        status: 409 as const,
        error: 'bundle revision changed; refresh and review the latest content before rejection',
      };
    }
    if (current[0].state !== 'generated' && current[0].state !== 'hold') {
      return {
        status: 409 as const,
        error: `bundle is already ${current[0].state}; only generated or held bundles can be rejected`,
      };
    }

    const rows = await tx
      .update(schema.contentBundle)
      .set({ state: 'rejected', updatedAt: new Date() })
      .where(
        and(
          eq(schema.contentBundle.id, id),
          eq(schema.contentBundle.orgId, orgId),
          eq(schema.contentBundle.state, current[0].state),
        ),
      )
      .returning();
    if (rows.length === 0) {
      return {
        status: 409 as const,
        error: 'bundle changed while rejection was being applied; retry the action',
      };
    }
    await writeAudit(tx, orgId, userId, 'bundle.reject', id, {});
    return { status: 200 as const, data: rows[0] };
  });
  if (result.status === 404) return apiError(c, 404, statusTitle(404), 'bundle not found');
  if (result.status === 409) return apiError(c, 409, statusTitle(409), result.error ?? 'conflict');
  return c.json({ data: result.data });
});

// GET /api/v1/bundles — list bundles for a model (dashboard approvals tab)
router.get('/', async (c) => {
  const orgId = requireOrg(c);
  if (!orgId) return apiError(c, 401, statusTitle(401), 'orgId required');
  const modelId = c.req.query('modelId');
  const state = c.req.query('state');
  const { limit, cursor } = parseCursor(c);

  const rows = await withOrgContext(orgId, async (tx) => {
    const conds = [
      eq(schema.contentBundle.orgId, orgId),
      modelAccessCondition(c.get('role'), orgId, c.get('userId'), schema.contentBundle.modelId),
      ...cursorLt(schema.contentBundle.createdAt, schema.contentBundle.id, cursor),
    ];
    if (modelId) conds.push(eq(schema.contentBundle.modelId, modelId));
    if (state) conds.push(eq(schema.contentBundle.state, state));
    const bundles: Array<typeof schema.contentBundle.$inferSelect> = await tx
      .select()
      .from(schema.contentBundle)
      .where(and(...conds))
      .limit(limit)
      .orderBy(sql`${schema.contentBundle.createdAt} DESC`, sql`${schema.contentBundle.id} DESC`);
    return Promise.all(bundles.map(async (bundle) => ({
      ...bundle,
      scanFailed: bundle.assetId !== null && bundle.tosReport?.verdict === 'pending'
        ? await getTosScanState(tx, orgId, bundle.id) === 'failed'
        : false,
    })));
  });
  const last = rows[rows.length - 1];
  return c.json({
    data: rows,
    meta: {
      total: rows.length,
      limit,
      next_cursor: nextCursor(last?.createdAt, last?.id, limit, rows.length),
    },
  });
});

export { router as bundlesRouter };
