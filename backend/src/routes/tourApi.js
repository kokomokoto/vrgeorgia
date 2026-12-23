import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import sharp from 'sharp';

import {
  createHotspot,
  createScene,
  createTour,
  deleteHotspot,
  deleteScene,
  deleteTour,
  getHotspot,
  getScene,
  getTour,
  getTourDraft,
  reorderScenes,
  updateHotspot,
  updateScene,
  updateTour,
} from '../services/tour/tourDb.js';
import { publishTour, getPublishedSnapshot } from '../services/tour/tourPublish.js';
import { validateEquirectangular } from '../services/tour/tourImageValidate.js';
import {
  compressPanoramaForCloudinary,
  isRemotePanoramaStorageReady,
  uploadPanoramaImage,
} from '../services/tour/panoramaImage.js';
import { deleteSceneImageFile } from '../services/tour/sceneFiles.js';
import { tourUploadPath, tourUploadUrl, TOUR_UPLOADS_DIR } from '../services/tour/tourPaths.js';
import { optionalAuth } from '../middleware/auth.js';
import { writeAudit } from '../services/auditLog.js';
import { Property } from '../models/Property.js';
import { listToursForUser, userCanManageTour } from '../utils/tourAccess.js';

const router = express.Router();
router.use(optionalAuth);

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' && forwarded.trim() ? forwarded.split(',')[0] : req.ip;
  return String(raw || '').trim().slice(0, 64);
}

async function findPropertyForTour(tourId) {
  const id = String(tourId || '').trim();
  if (!id) return null;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Property.findOne({ tourLink: { $regex: new RegExp(`/v/${escaped}`, 'i') } })
    .select('title numericId')
    .lean();
}

function requireTourUser(req, res) {
  if (req.user?.id) return true;
  res.status(401).json({ error: 'Authentication required' });
  return false;
}

async function requireTourAccess(req, res, tourId) {
  if (!requireTourUser(req, res)) return false;
  if (!tourId) {
    res.status(400).json({ error: 'tourId is required' });
    return false;
  }
  if (!(await getTour(tourId))) {
    res.status(404).json({ error: 'Tour not found' });
    return false;
  }
  if (!(await userCanManageTour(req.user.id, tourId))) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  return true;
}

async function auditTour(req, action, tourId, meta = {}) {
  const property = await findPropertyForTour(tourId);
  const anonymous = !req.user?.id;
  await writeAudit(req.user?.id || null, action, 'tour', tourId, {
    anonymous,
    ...(anonymous ? { ip: clientIp(req) } : {}),
    propertyId: property?._id ? String(property._id) : '',
    propertyNumericId: property?.numericId || '',
    propertyTitle: property?.title || '',
    ...meta,
  });
}

const PANORAMA_MAX_MB = Number(process.env.TOUR_PANORAMA_MAX_MB || 50);
const uploadPanorama = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PANORAMA_MAX_MB * 1024 * 1024 },
});

const SCENE_NUMERIC_FIELDS = [
  'sort_order',
  'default_yaw',
  'default_pitch',
  'default_zoom',
  'auto_rotate_speed',
  'intro_animation_ms',
  'intro_from_yaw',
  'intro_from_pitch',
  'min_fov',
  'max_fov',
  'min_pitch',
  'max_pitch',
  'min_yaw',
  'max_yaw',
  'click_to_advance',
  'default_view_custom',
  'pan_enabled',
  'pan_segment_ms',
  'pan_speed_rpm',
  'auto_advance_after_pan',
];

function parseScenePatch(body) {
  const data = {};

  if (typeof body.pan_keyframes_json === 'string') {
    data.pan_keyframes_json = body.pan_keyframes_json;
  } else if (body.pan_keyframes_json === null) {
    data.pan_keyframes_json = null;
  }

  if (typeof body.name === 'string') {
    const name = body.name.trim();
    if (!name) return { error: 'Scene name cannot be empty', status: 400 };
    data.name = name;
  }
  if (typeof body.image_path === 'string') data.image_path = body.image_path;

  for (const key of SCENE_NUMERIC_FIELDS) {
    if (body[key] !== undefined && body[key] !== null) {
      data[key] = Number(body[key]);
    } else if (
      body[key] === null &&
      (key === 'intro_from_yaw' || key === 'intro_from_pitch')
    ) {
      data[key] = null;
    }
  }

  return { data };
}

// ─── Tours ───

router.get('/tours', async (req, res, next) => {
  try {
    if (!requireTourUser(req, res)) return;
    const tours = await listToursForUser(req.user.id);
    res.json(tours);
  } catch (err) {
    next(err);
  }
});

router.post('/tours', async (req, res, next) => {
  try {
    if (!requireTourUser(req, res)) return;
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : 'Untitled tour';
    const tour = await createTour(title, req.user.id);
    await auditTour(req, 'tour.created', tour.id, { tourTitle: tour.title || title });
    res.status(201).json(tour);
  } catch (err) {
    next(err);
  }
});

router.get('/tours/:id', async (req, res, next) => {
  try {
    if (!(await requireTourAccess(req, res, req.params.id))) return;
    const draft = await getTourDraft(req.params.id);
    if (!draft) {
      return res.status(404).json({ error: 'Tour not found' });
    }
    res.json(draft);
  } catch (err) {
    next(err);
  }
});

router.patch('/tours/:id', async (req, res, next) => {
  try {
    if (!(await requireTourAccess(req, res, req.params.id))) return;
    const before = await getTour(req.params.id);
    const nextTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;
    const tour = await updateTour(req.params.id, { title: nextTitle });
    if (!tour) {
      return res.status(404).json({ error: 'Tour not found' });
    }
    if (before && nextTitle && nextTitle !== before.title) {
      await auditTour(req, 'tour.renamed', tour.id, {
        tourTitle: tour.title,
        previousTitle: before.title || '',
      });
    }
    res.json(tour);
  } catch (err) {
    next(err);
  }
});

router.delete('/tours/:id', async (req, res, next) => {
  try {
    if (!(await requireTourAccess(req, res, req.params.id))) return;
    const before = await getTour(req.params.id);
    const ok = await deleteTour(req.params.id, req.user?.id || null);
    if (!ok) {
      return res.status(404).json({ error: 'Tour not found' });
    }
    await auditTour(req, 'tour.trashed', req.params.id, { tourTitle: before?.title || '' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/tours/:id/publish', async (req, res, next) => {
  try {
    if (!(await requireTourAccess(req, res, req.params.id))) return;
    const result = await publishTour(req.params.id);
    const scenes = result.snapshot.scenes || [];
    const sceneCount = scenes.filter((s) => s.image_path).length;
    await auditTour(req, 'tour.published', req.params.id, {
      tourTitle: result.tour?.title || '',
      sceneCount,
      sceneNames: scenes.map((s) => s.name).filter(Boolean).slice(0, 30),
    });
    res.json({
      tour: result.tour,
      publishedAt: result.tour.published_at,
      sceneCount,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Publish failed' });
  }
});

router.get('/tours/:id/published', async (req, res, next) => {
  try {
    const tour = await getTour(req.params.id);
    if (!tour) {
      return res.status(404).json({ error: 'Tour not found' });
    }
    const snapshot = await getPublishedSnapshot(req.params.id);
    if (!snapshot) {
      return res.status(404).json({ error: 'Tour has not been published yet' });
    }
    res.json({
      tour: {
        id: tour.id,
        title: tour.title,
        published_at: tour.published_at,
      },
      snapshot,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/tours/:id/scenes/reorder', async (req, res, next) => {
  try {
    const tourId = req.params.id;
    if (!(await requireTourAccess(req, res, tourId))) return;
    const sceneIds = req.body?.sceneIds;
    if (!Array.isArray(sceneIds) || !sceneIds.every((x) => typeof x === 'string')) {
      return res.status(400).json({ error: 'sceneIds must be an array of strings' });
    }
    const ok = await reorderScenes(tourId, sceneIds);
    if (!ok) {
      return res.status(400).json({ error: 'Invalid scene order' });
    }
    await auditTour(req, 'tour.scenes_reordered', tourId, { sceneCount: sceneIds.length });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ─── Scenes ───

router.post('/scenes', async (req, res, next) => {
  try {
    const tourId = req.body?.tourId;
    const name =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : 'New scene';

    if (!(await requireTourAccess(req, res, tourId))) return;

    const scene = await createScene(tourId, name);
    await auditTour(req, 'tour.scene_created', tourId, {
      sceneId: scene.id,
      sceneName: scene.name || name,
    });
    res.status(201).json(scene);
  } catch (err) {
    next(err);
  }
});

router.patch('/scenes/:id', async (req, res, next) => {
  try {
    const parsed = parseScenePatch(req.body || {});
    if (parsed.error) {
      return res.status(parsed.status).json({ error: parsed.error });
    }
    const before = await getScene(req.params.id);
    if (!before) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, before.tour_id))) return;
    const scene = await updateScene(req.params.id, parsed.data);
    if (!scene) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (before && parsed.data.name && parsed.data.name !== before.name) {
      await auditTour(req, 'tour.scene_renamed', scene.tour_id, {
        sceneId: scene.id,
        sceneName: scene.name,
        previousName: before.name || '',
      });
    }
    if (before && parsed.data.image_path && parsed.data.image_path !== before.image_path) {
      await auditTour(req, before.image_path ? 'tour.panorama_replaced' : 'tour.panorama_uploaded', scene.tour_id, {
        sceneId: scene.id,
        sceneName: scene.name || before.name || '',
      });
    }
    res.json(scene);
  } catch (err) {
    next(err);
  }
});

router.delete('/scenes/:id', async (req, res, next) => {
  try {
    const scene = await getScene(req.params.id);
    if (!scene) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, scene.tour_id))) return;
    const published = await getPublishedSnapshot(scene.tour_id);
    const stillLive = (published?.scenes || []).some(
      (item) => item?.image_path && item.image_path === scene.image_path
    );
    if (!stillLive) {
      deleteSceneImageFile(scene.tour_id, scene.image_path);
    }
    const ok = await deleteScene(req.params.id);
    if (!ok) {
      return res.status(500).json({ error: 'Failed to delete scene' });
    }
    await auditTour(req, 'tour.scene_deleted', scene.tour_id, {
      sceneId: scene.id,
      sceneName: scene.name || '',
      ...(scene.image_path ? { imageRemoved: !stillLive } : {}),
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ─── Hotspots ───

router.post('/hotspots', async (req, res, next) => {
  try {
    const { sceneId, targetSceneId } = req.body || {};
    const yaw = Number(req.body?.yaw);
    const pitch = Number(req.body?.pitch);
    const label =
      typeof req.body?.label === 'string' ? req.body.label.trim() || null : null;

    if (!sceneId || !targetSceneId) {
      return res.status(400).json({ error: 'sceneId and targetSceneId are required' });
    }
    if (Number.isNaN(yaw) || Number.isNaN(pitch)) {
      return res.status(400).json({ error: 'yaw and pitch must be numbers' });
    }

    const scene = await getScene(sceneId);
    const target = await getScene(targetSceneId);
    if (!scene || !target) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, scene.tour_id))) return;
    if (scene.tour_id !== target.tour_id) {
      return res.status(400).json({ error: 'Scenes must belong to the same tour' });
    }
    if (sceneId === targetSceneId) {
      return res.status(400).json({ error: 'Target scene must be different' });
    }

    const hotspot = await createHotspot(sceneId, targetSceneId, yaw, pitch, label);
    await auditTour(req, 'tour.hotspot_created', scene.tour_id, {
      sceneId: scene.id,
      sceneName: scene.name || '',
      targetSceneName: target.name || '',
      label: label || '',
    });
    res.status(201).json(hotspot);
  } catch (err) {
    next(err);
  }
});

router.patch('/hotspots/:id', async (req, res, next) => {
  try {
    const existing = await getHotspot(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Hotspot not found' });
    }
    const ownerScene = await getScene(existing.scene_id);
    if (!ownerScene) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, ownerScene.tour_id))) return;

    const body = req.body || {};
    if (body.targetSceneId) {
      const target = await getScene(body.targetSceneId);
      const scene = await getScene(existing.scene_id);
      if (!target || !scene || scene.tour_id !== target.tour_id) {
        return res.status(400).json({ error: 'Invalid target scene' });
      }
      if (body.targetSceneId === existing.scene_id) {
        return res.status(400).json({ error: 'Target scene must be different' });
      }
    }

    const hotspot = await updateHotspot(req.params.id, {
      target_scene_id: body.targetSceneId,
      yaw: body.yaw !== undefined ? Number(body.yaw) : undefined,
      pitch: body.pitch !== undefined ? Number(body.pitch) : undefined,
      label:
        body.label !== undefined
          ? typeof body.label === 'string'
            ? body.label.trim() || null
            : null
          : undefined,
    });

    if (!hotspot) {
      return res.status(404).json({ error: 'Hotspot not found' });
    }
    res.json(hotspot);
  } catch (err) {
    next(err);
  }
});

router.delete('/hotspots/:id', async (req, res, next) => {
  try {
    const hotspot = await getHotspot(req.params.id);
    if (!hotspot) {
      return res.status(404).json({ error: 'Hotspot not found' });
    }
    const scene = await getScene(hotspot.scene_id);
    if (!scene) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, scene.tour_id))) return;
    const target = await getScene(hotspot.target_scene_id);
    const ok = await deleteHotspot(req.params.id);
    if (!ok) {
      return res.status(404).json({ error: 'Hotspot not found' });
    }
    if (scene) {
      await auditTour(req, 'tour.hotspot_deleted', scene.tour_id, {
        sceneId: scene.id,
        sceneName: scene.name || '',
        targetSceneName: target?.name || '',
        label: hotspot.label || '',
      });
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ─── Panorama upload ───

router.post('/upload', (req, res, next) => {
  if (!requireTourUser(req, res)) return;
  next();
}, uploadPanorama.single('file'), async (req, res, next) => {
  try {
    const sceneId = req.body?.sceneId;
    const file = req.file;

    if (!sceneId || !file) {
      return res.status(400).json({ error: 'sceneId and file are required' });
    }

    const scene = await getScene(sceneId);
    if (!scene) {
      return res.status(404).json({ error: 'Scene not found' });
    }
    if (!(await requireTourAccess(req, res, scene.tour_id))) return;

    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.mimetype)) {
      return res.status(400).json({ error: 'Only JPEG, PNG, and WebP images are allowed' });
    }

    try {
      await validateEquirectangular(file.buffer);
    } catch (e) {
      return res.status(400).json({ error: e.message || 'Invalid image' });
    }

    if (isRemotePanoramaStorageReady()) {
      try {
        const compressed = await compressPanoramaForCloudinary(file.buffer);
        const imageUrl = await uploadPanoramaImage(
          compressed,
          scene.tour_id,
          sceneId
        );
        if (scene.image_path?.startsWith('/api/uploads/')) {
          deleteSceneImageFile(scene.tour_id, scene.image_path);
        }
        const updated = await updateScene(sceneId, { image_path: imageUrl });
        await auditTour(req, scene.image_path ? 'tour.panorama_replaced' : 'tour.panorama_uploaded', scene.tour_id, {
          sceneId: scene.id,
          sceneName: scene.name || '',
        });
        return res.json(updated);
      } catch (e) {
        return res.status(400).json({ error: e.message || 'Upload failed' });
      }
    }

    const ext =
      file.mimetype === 'image/png'
        ? 'png'
        : file.mimetype === 'image/webp'
          ? 'webp'
          : 'jpg';

    const tourDir = path.join(TOUR_UPLOADS_DIR, scene.tour_id);
    fs.mkdirSync(tourDir, { recursive: true });

    const filename = `${sceneId}.${ext}`;
    const fullPath = tourUploadPath(scene.tour_id, filename);

    if (scene.image_path) {
      deleteSceneImageFile(scene.tour_id, scene.image_path);
    }

    let output = file.buffer;
    let outExt = ext;
    try {
      output = await sharp(file.buffer)
        .resize(8192, 4096, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 90, mozjpeg: true })
        .toBuffer();
      outExt = 'jpg';
    } catch {
      output = file.buffer;
      outExt = ext;
    }

    const outFilename = outExt === ext ? filename : `${sceneId}.jpg`;
    const outPath = tourUploadPath(scene.tour_id, outFilename);

    if (outFilename !== filename && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }

    fs.writeFileSync(outPath, output);

    const imageUrl = tourUploadUrl(scene.tour_id, outFilename);
    const updated = await updateScene(sceneId, { image_path: imageUrl });
    await auditTour(req, scene.image_path ? 'tour.panorama_replaced' : 'tour.panorama_uploaded', scene.tour_id, {
      sceneId: scene.id,
      sceneName: scene.name || '',
    });
    res.json(updated);
  } catch (err) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `ფოტო ძალიან დიდია. მაქსიმუმ ${PANORAMA_MAX_MB} MB.`,
      });
    }
    next(err);
  }
});

// ─── Local panorama files (dev fallback) ───

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

router.get('/uploads/:tourId/:filename', (req, res) => {
  const { tourId, filename } = req.params;
  if (filename.includes('..') || filename.includes('/')) {
    return res.status(400).json({ error: 'Invalid filename' });
  }

  const fullPath = tourUploadPath(tourId, filename);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Not found' });
  }

  const ext = path.extname(filename).toLowerCase();
  res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(fullPath);
});

export default router;
