import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { Property } from '../models/Property.js';
import Agent from '../models/Agent.js';
import Message from '../models/Message.js';
import { PageView } from '../models/PageView.js';
import { AdminAuditLog } from '../models/AdminAuditLog.js';
import { requireAuth } from '../middleware/auth.js';
import { writeAudit } from '../services/auditLog.js';
import { getTourBuilderPublicBase, normalizeTourLink } from '../utils/tourLink.js';
import { TourModel, SceneModel } from '../models/tourModels.js';
import { deleteTour } from '../services/tour/tourDb.js';
import { listTrashedTours, restoreTrashedTour } from '../services/tour/tourTrash.js';
import { syncAgentProfileForUser, backfillMissingAgentProfiles } from '../services/agentProfile.js';
import { applyPropertyQueryFilters, applyListingVisibilityFilter, queryPropertiesSorted } from '../utils/propertyQueryFilters.js';
import { getSearchAnalyticsStats } from '../utils/searchAnalyticsAgg.js';
import { getAgentPortfolioStats } from '../utils/agentPortfolioStats.js';
import { parseAnalyticsPeriodDays, analyticsPeriodStartDate } from '../utils/analyticsPeriod.js';
import { isAdminRole, isAgentRole, USER_ROLES } from '../utils/userRoles.js';
import { buildPropertyTextSearchOr } from '../utils/propertySearch.js';
import {
  PROPERTY_DELETED,
  PROPERTY_NOT_DELETED,
  withNotDeleted,
  softDeletePropertyDoc,
  softDeletePropertiesByUserId,
  restorePropertyById,
} from '../utils/propertySoftDelete.js';
import {
  archiveTrashedProperty,
  listArchivedProperties,
  restoreArchivedProperty,
} from '../services/propertyArchive.js';
import {
  ensureFaqContent,
  ensureAboutContent,
  ensureHomeDesignContent,
  ensureServicesContent,
  ensureBrandingContent,
  faqPublicPayload,
  aboutPublicPayload,
  homeDesignAdminPayload,
  servicesAdminPayload,
  brandingPublicPayload,
  normalizeFaqItems,
  normalizeAboutByLang,
  normalizeServicesContent,
  normalizeBranding,
  normalizeHomeDesignLayout,
  normalizeHomeDesignPresets,
  MAX_HOME_DESIGN_PRESETS,
  PRESET_NAME_MAX,
} from '../utils/siteContentService.js';
import multer from 'multer';
import { uploadImageBuffer } from '../services/mediaStorage.js';
import {
  DEFAULT_DUPLICATE_WINDOW_MINUTES,
  findDuplicatePropertyGroups,
  findPhotolessProperties,
  mergeDuplicateProperties,
} from '../services/duplicateProperties.js';
import {
  needsExternalMediaResolve,
  resolveExternalMediaUrl,
} from '../utils/resolveExternalMediaUrl.js';

async function resolveServicesMediaUrls(normalized) {
  const sections = await Promise.all(
    (normalized.sections || []).map(async (section) => {
      let imageUrl = String(section.imageUrl || '').trim();
      if (imageUrl && needsExternalMediaResolve(imageUrl)) {
        try {
          const r = await resolveExternalMediaUrl(imageUrl);
          if (r?.url) imageUrl = r.url;
        } catch {
          /* keep original page URL */
        }
      }
      const projects = Array.isArray(section.projects)
        ? await Promise.all(
            section.projects.map(async (project) => {
              if (!project) return project;
              const resolveItemUrl = async (item) => {
                const url = String(item?.url || '').trim();
                if (!url || !needsExternalMediaResolve(url)) return item;
                try {
                  const r = await resolveExternalMediaUrl(url);
                  return r?.url ? { ...item, url: r.url } : item;
                } catch {
                  return item;
                }
              };
              const media = Array.isArray(project.media)
                ? await Promise.all(project.media.map(resolveItemUrl))
                : project.media;
              const compares = Array.isArray(project.compares)
                ? await Promise.all(
                    project.compares.map(async (row) => {
                      if (!row) return row;
                      const before = row.before ? await resolveItemUrl(row.before) : row.before;
                      const after = row.after ? await resolveItemUrl(row.after) : row.after;
                      return { ...row, before, after };
                    })
                  )
                : project.compares;
              return { ...project, media, compares };
            })
          )
        : section.projects;
      return { ...section, imageUrl, projects };
    })
  );
  return { ...normalized, sections };
}

function extFromUpload(file) {
  const mime = String(file?.mimetype || '').toLowerCase();
  const name = String(file?.originalname || '');
  if (mime.includes('png') || /\.png$/i.test(name)) return 'png';
  if (mime.includes('webp') || /\.webp$/i.test(name)) return 'webp';
  if (mime.includes('gif') || /\.gif$/i.test(name)) return 'gif';
  if (mime.includes('svg') || /\.svg$/i.test(name)) return 'svg';
  if (mime.includes('mp4') || /\.mp4$/i.test(name)) return 'mp4';
  if (mime.includes('webm') || /\.webm$/i.test(name)) return 'webm';
  if (mime.includes('jpeg') || mime.includes('jpg') || /\.jpe?g$/i.test(name)) return 'jpg';
  const m = name.match(/\.([a-z0-9]+)$/i);
  return m ? m[1].toLowerCase() : 'bin';
}

const router = express.Router();

// Admin middleware - check if user is admin
const adminMiddleware = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user || !isAdminRole(user.role)) {
      return res.status(403).json({ message: 'წვდომა აკრძალულია. მხოლოდ ადმინისტრატორისთვის.' });
    }
    next();
  } catch (error) {
    res.status(500).json({ message: 'სერვერის შეცდომა' });
  }
};

// Lightweight counts for admin sidebar badges
router.get('/counts', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const [pendingRegistrations, pendingProperties, trashCount, duplicateGroups, photolessList] =
      await Promise.all([
        User.countDocuments({ status: 'pending' }),
        Property.countDocuments(withNotDeleted({ status: 'pending' })),
        Property.countDocuments(PROPERTY_DELETED),
        // ბეიჯისთვის მოკლე პერიოდი საკმარისია — სრული სკანი /duplicates-ზეა
        findDuplicatePropertyGroups({ sinceDays: 30 }).catch(() => []),
        findPhotolessProperties({ sinceDays: 30, limit: 200 }).catch(() => []),
      ]);
    // ბეიჯი ორივე პრობლემას აჩვენებს — ერთსა და იმავე გვერდზე მოგვარდება
    const duplicateCount =
      duplicateGroups.reduce((sum, g) => sum + g.count - 1, 0) + photolessList.length;
    res.json({ pendingRegistrations, pendingProperties, trashCount, duplicateCount });
  } catch (_error) {
    res.status(500).json({ message: 'მონაცემების მიღება ვერ მოხერხდა' });
  }
});

// Get dashboard statistics
router.get('/stats', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const totalUsers = await User.countDocuments();
    const pendingRegistrations = await User.countDocuments({ status: 'pending' });
    const totalAgents = await Agent.countDocuments();
    const unverifiedAgents = await Agent.countDocuments({ verified: false });
    const totalProperties = await Property.countDocuments(PROPERTY_NOT_DELETED);
    const pendingProperties = await Property.countDocuments(withNotDeleted({ status: 'pending' }));
    const activeProperties = await Property.countDocuments(withNotDeleted({ status: 'active' }));
    const totalMessages = await Message.countDocuments();
    
    // Get registrations by date (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    const recentUsers = await User.countDocuments({ createdAt: { $gte: thirtyDaysAgo } });
    const recentProperties = await Property.countDocuments(
      withNotDeleted({ createdAt: { $gte: thirtyDaysAgo } })
    );
    
    // Get properties by type
    const propertiesByType = await Property.aggregate([
      { $match: PROPERTY_NOT_DELETED },
      { $group: { _id: '$type', count: { $sum: 1 } } }
    ]);
    
    // Get properties by deal type
    const propertiesByDealType = await Property.aggregate([
      { $match: PROPERTY_NOT_DELETED },
      { $group: { _id: '$dealType', count: { $sum: 1 } } }
    ]);
    
    // Get users by role
    const usersByRole = await User.aggregate([
      { $group: { _id: '$role', count: { $sum: 1 } } }
    ]);
    
    // Daily registrations for chart (last 7 days)
    const dailyStats = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      date.setHours(0, 0, 0, 0);
      const nextDate = new Date(date);
      nextDate.setDate(nextDate.getDate() + 1);
      
      const usersCount = await User.countDocuments({
        createdAt: { $gte: date, $lt: nextDate }
      });
      const propertiesCount = await Property.countDocuments(
        withNotDeleted({ createdAt: { $gte: date, $lt: nextDate } })
      );
      
      dailyStats.push({
        date: date.toISOString().split('T')[0],
        users: usersCount,
        properties: propertiesCount
      });
    }
    
    res.json({
      totalUsers,
      pendingRegistrations,
      totalAgents,
      unverifiedAgents,
      totalProperties,
      pendingProperties,
      activeProperties,
      totalMessages,
      recentUsers,
      recentProperties,
      propertiesByType,
      propertiesByDealType,
      usersByRole,
      dailyStats
    });
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ message: 'სტატისტიკის მიღება ვერ მოხერხდა' });
  }
});

// Get all users with pagination
router.get('/users', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const search = req.query.search || '';
    const role = req.query.role || '';
    const status = req.query.status || '';
    
    const query = {};
    if (search) {
      query.$or = [
        { email: { $regex: search, $options: 'i' } },
        { name: { $regex: search, $options: 'i' } }
      ];
    }
    if (role) {
      query.role = role;
    }
    if (status) {
      query.status = status;
    }
    
    const total = await User.countDocuments(query);
    const users = await User.find(query)
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);
    
    res.json({
      users,
      total,
      page,
      pages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ message: 'მომხმარებლების მიღება ვერ მოხერხდა' });
  }
});

// Update user
router.put('/users/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { role, name, email, phone } = req.body;
    if (role && !USER_ROLES.includes(role)) {
      return res.status(400).json({ message: 'არასწორი როლი' });
    }
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { role, name, email, phone },
      { new: true }
    ).select('-passwordHash');
    
    if (!user) {
      return res.status(404).json({ message: 'მომხმარებელი ვერ მოიძებნა' });
    }

    await syncAgentProfileForUser(user);
    
    await writeAudit(req.user.id, 'user.updated', 'user', req.params.id, { role, email, phone, name });
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'განახლება ვერ მოხერხდა' });
  }
});

// Admin: set / reset user password (e.g. when agent forgot password)
router.put('/users/:id/password', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const newPassword = String(req.body?.newPassword || '').trim();
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'ახალი პაროლი მინიმუმ 6 სიმბოლო უნდა იყოს' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'მომხმარებელი ვერ მოიძებნა' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    await user.save();

    await writeAudit(req.user.id, 'user.password_reset', 'user', req.params.id, {
      email: user.email,
      role: user.role,
    });

    res.json({
      ok: true,
      message: 'პაროლი წარმატებით განახლდა',
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });
  } catch (error) {
    res.status(500).json({ message: 'პაროლის აღდგენა ვერ მოხერხდა' });
  }
});

// Approve a pending registration
router.put('/users/:id/approve', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status: 'approved' },
      { new: true }
    ).select('-passwordHash');
    if (!user) return res.status(404).json({ message: 'მომხმარებელი ვერ მოიძებნა' });

    if (isAgentRole(user.role)) {
      await syncAgentProfileForUser(user, { forceActive: true });
    }

    await writeAudit(req.user.id, 'user.approved', 'user', req.params.id);
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'დამტკიცება ვერ მოხერხდა' });
  }
});

// Reject a pending registration
router.put('/users/:id/reject', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status: 'rejected' },
      { new: true }
    ).select('-passwordHash');
    if (!user) return res.status(404).json({ message: 'მომხმარებელი ვერ მოიძებნა' });

    if (isAgentRole(user.role)) {
      await Agent.findOneAndUpdate({ user: user._id }, { active: false });
    }

    await writeAudit(req.user.id, 'user.rejected', 'user', req.params.id);
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'უარყოფა ვერ მოხერხდა' });
  }
});

// Delete user — optionally keep their properties (?keepProperties=true)
router.delete('/users/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const keepProperties = req.query.keepProperties === 'true';
    const user = await User.findByIdAndDelete(req.params.id);
    if (!user) {
      return res.status(404).json({ message: 'მომხმარებელი ვერ მოიძებნა' });
    }

    // დაკავშირებული აგენტის პროფილიც წაიშალოს
    await Agent.deleteOne({ user: req.params.id });

    let deletedProperties = 0;
    if (!keepProperties) {
      deletedProperties = await softDeletePropertiesByUserId(req.params.id, req.user.id);
    }

    await writeAudit(req.user.id, 'user.deleted', 'user', req.params.id, { keepProperties, deletedProperties });
    res.json({ message: 'მომხმარებელი წაიშალა', deletedProperties });
  } catch (error) {
    res.status(500).json({ message: 'წაშლა ვერ მოხერხდა' });
  }
});

// Get all agents with pagination
router.get('/agents', requireAuth, adminMiddleware, async (req, res) => {
  try {
    await backfillMissingAgentProfiles();

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const search = req.query.search || '';
    const verified = req.query.verified;
    
    const query = {};
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { company: { $regex: search, $options: 'i' } }
      ];
    }
    if (verified !== undefined) {
      query.verified = verified === 'true';
    }
    
    const total = await Agent.countDocuments(query);
    const agents = await Agent.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const userIds = agents.map((a) => a.user).filter(Boolean);
    const countRows = userIds.length
      ? await Property.aggregate([
          { $match: { userId: { $in: userIds }, ...PROPERTY_NOT_DELETED } },
          { $group: { _id: '$userId', propertyCount: { $sum: 1 } } },
        ])
      : [];
    const countByUser = new Map(
      countRows.map((r) => [String(r._id), r.propertyCount])
    );

    const agentsWithCounts = agents.map((a) => ({
      ...a,
      propertyCount: a.user ? countByUser.get(String(a.user)) ?? 0 : 0,
    }));

    res.json({
      agents: agentsWithCounts,
      total,
      page,
      pages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ message: 'აგენტების მიღება ვერ მოხერხდა' });
  }
});

// აგენტების ანალიტიკა (განცხადებები, კატეგორიები, ნახვები)
router.get('/agents/stats', requireAuth, adminMiddleware, async (req, res) => {
  try {
    await backfillMissingAgentProfiles();
    const { period = '30d' } = req.query;
    const periodDays = parseAnalyticsPeriodDays(period, 30);
    const startDate = analyticsPeriodStartDate(periodDays);
    const matchStage = { createdAt: { $gte: startDate } };
    const stats = await getAgentPortfolioStats(matchStage);
    res.json({ ...stats, period: periodDays, periodKey: period });
  } catch (error) {
    res.status(500).json({ message: 'აგენტების სტატისტიკის მიღება ვერ მოხერხდა' });
  }
});

// Single agent (admin) + listing count
router.get('/agents/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    await backfillMissingAgentProfiles();

    const agent = await Agent.findById(req.params.id).populate('user', 'name email role avatar phone');
    if (!agent) {
      return res.status(404).json({ message: 'აგენტი ვერ მოიძებნა' });
    }

    const doc = agent.toObject();
    const u = doc.user;
    if (u && typeof u === 'object') {
      if (!doc.photo && u.avatar) doc.photo = u.avatar;
      const userName = String(u.name || '').trim();
      if (userName) doc.name = userName;
      doc.user = u._id;
    }

    const userId = u?._id || doc.user;
    const propertyCount = userId
      ? await Property.countDocuments(withNotDeleted({ userId }))
      : 0;
    res.json({ agent: doc, propertyCount, userId: userId || null });
  } catch (error) {
    res.status(500).json({ message: 'აგენტის მიღება ვერ მოხერხდა' });
  }
});

// Verify/Unverify agent
router.put('/agents/:id/verify', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { verified } = req.body;
    const agent = await Agent.findByIdAndUpdate(
      req.params.id,
      { verified },
      { new: true }
    );
    
    if (!agent) {
      return res.status(404).json({ message: 'აგენტი ვერ მოიძებნა' });
    }
    
    await writeAudit(req.user.id, verified ? 'agent.verified' : 'agent.unverified', 'agent', req.params.id);
    res.json(agent);
  } catch (error) {
    res.status(500).json({ message: 'განახლება ვერ მოხერხდა' });
  }
});

// ჩართვა/გამორთვა — აგენტის „მოთხოვნა“ ფუნქცია
router.put('/agents/:id/request-feature', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const enabled = Boolean(req.body?.enabled);
    const agent = await Agent.findByIdAndUpdate(
      req.params.id,
      { requestFeatureEnabled: enabled },
      { new: true }
    );

    if (!agent) {
      return res.status(404).json({ message: 'აგენტი ვერ მოიძებნა' });
    }

    await writeAudit(
      req.user.id,
      enabled ? 'agent.request_feature_enabled' : 'agent.request_feature_disabled',
      'agent',
      req.params.id
    );
    res.json(agent);
  } catch (error) {
    res.status(500).json({ message: 'განახლება ვერ მოხერხდა' });
  }
});

// Delete agent — optionally also delete their listings (?deleteProperties=true)
// and optionally delete the linked user account (?deleteUser=true)
router.delete('/agents/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const deleteProperties = req.query.deleteProperties === 'true';
    const deleteUser = req.query.deleteUser === 'true';
    const agent = await Agent.findByIdAndDelete(req.params.id);
    if (!agent) {
      return res.status(404).json({ message: 'აგენტი ვერ მოიძებნა' });
    }

    let deletedProperties = 0;
    if (agent.user) {
      if (deleteProperties) {
        deletedProperties = await softDeletePropertiesByUserId(agent.user, req.user.id);
      }
      if (deleteUser) {
        await User.findByIdAndDelete(agent.user);
      } else {
        // ანგარიში რჩება, მაგრამ აღარ არის აგენტი
        await User.findByIdAndUpdate(agent.user, { role: 'user' });
      }
    }

    await writeAudit(req.user.id, 'agent.deleted', 'agent', req.params.id, {
      deleteProperties,
      deleteUser,
      deletedProperties,
      ownerUserId: agent.user ? String(agent.user) : undefined,
    });
    res.json({ message: 'აგენტი წაიშალა', deletedProperties });
  } catch (error) {
    res.status(500).json({ message: 'წაშლა ვერ მოხერხდა' });
  }
});

// Get all properties with pagination (admin view)
router.get('/properties', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const filter = {};
    if (req.query.status) {
      filter.status = req.query.status;
    }
    if (req.query.userId) {
      filter.userId = req.query.userId;
    }

    const pinnedRaw = String(req.query.pinned || '').trim().toLowerCase();
    if (pinnedRaw === 'true' || pinnedRaw === '1') {
      filter.pinned = true;
    } else if (pinnedRaw === 'false' || pinnedRaw === '0') {
      filter.pinned = { $ne: true };
    }

    applyListingVisibilityFilter(
      filter,
      req.query.listingVisibility || req.query.brokerListingMode || ''
    );

    const filterQuery = {
      ...req.query,
      q: req.query.q || req.query.search || undefined,
    };
    await applyPropertyQueryFilters(filter, filterQuery);
    const activeFilter = withNotDeleted(filter);

    const total = await Property.countDocuments(activeFilter);
    const sortedRows = await queryPropertiesSorted(Property, activeFilter, req.query.sort, {
      skip: (pageNum - 1) * limitNum,
      limit: limitNum,
    });
    const ids = sortedRows.map((p) => p._id);
    const populated = ids.length
      ? await Property.find({ _id: { $in: ids } }).populate('userId', 'name email')
      : [];
    const byId = new Map(populated.map((p) => [String(p._id), p]));
    const properties = ids.map((id) => byId.get(String(id))).filter(Boolean);

    res.json({
      properties,
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1,
    });
  } catch (error) {
    res.status(500).json({ message: 'განცხადებების მიღება ვერ მოხერხდა' });
  }
});

// Approve/Reject property
router.put('/properties/:id/status', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { status, reason = '' } = req.body;
    const property = await Property.findById(req.params.id).populate('userId', 'name email');
    
    if (!property) {
      return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა' });
    }
    property.status = status;
    property.moderationHistory = property.moderationHistory || [];
    property.moderationHistory.push({ status, reason, adminId: req.user.id });
    await property.save();
    
    await writeAudit(req.user.id, 'property.status_changed', 'property', req.params.id, { status, reason });
    res.json(property);
  } catch (error) {
    res.status(500).json({ message: 'განახლება ვერ მოხერხდა' });
  }
});

router.put('/properties/bulk-status', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { ids = [], status, reason = '' } = req.body;
    if (!Array.isArray(ids) || ids.length === 0 || !status) {
      return res.status(400).json({ message: 'მიუთითეთ ids და status' });
    }

    const properties = await Property.find({ _id: { $in: ids } });
    for (const property of properties) {
      property.status = status;
      property.moderationHistory = property.moderationHistory || [];
      property.moderationHistory.push({ status, reason, adminId: req.user.id });
      await property.save();
      await writeAudit(req.user.id, 'property.bulk_status_changed', 'property', property._id, { status, reason });
    }

    res.json({ ok: true, updated: properties.length });
  } catch (error) {
    res.status(500).json({ message: 'მასიური განახლება ვერ მოხერხდა' });
  }
});

// Transfer property to another agent
router.put('/properties/:id/transfer', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const targetAgentId = String(req.body.agentId || req.body.targetAgentId || '').trim();
    if (!targetAgentId) {
      return res.status(400).json({ message: 'მიუთითეთ ახალი აგენტი' });
    }

    const property = await Property.findOne({ _id: req.params.id, ...PROPERTY_NOT_DELETED });
    if (!property) {
      return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა' });
    }

    const agent = await Agent.findById(targetAgentId).populate('user', 'name email phone status role');
    if (!agent?.user) {
      return res.status(404).json({ message: 'აგენტი ვერ მოიძებნა' });
    }

    const newUserId = agent.user._id || agent.user;
    const oldUserId = property.userId;
    if (String(oldUserId) === String(newUserId)) {
      return res.status(400).json({ message: 'განცხადება უკვე ამ აგენტის საკუთრებაა' });
    }

    const fromAgent = await Agent.findOne({ user: oldUserId }).select('name _id').lean();

    property.userId = newUserId;
    property.agentId = agent._id;
    property.contact = {
      phone: agent.phone || property.contact?.phone || '',
      email: agent.email || property.contact?.email || '',
    };
    property.editDraft = undefined;
    await property.save();

    await writeAudit(req.user.id, 'property.transferred', 'property', property._id, {
      fromUserId: String(oldUserId),
      fromAgentId: fromAgent?._id ? String(fromAgent._id) : undefined,
      fromAgentName: fromAgent?.name || undefined,
      toUserId: String(newUserId),
      toAgentId: String(agent._id),
      toAgentName: agent.name,
    });

    const updated = await Property.findById(property._id)
      .populate('userId', 'name email phone')
      .lean();

    res.json({
      message: `განცხადება გადაეცა აგენტს: ${agent.name}`,
      property: updated,
    });
  } catch (error) {
    res.status(500).json({ message: 'გადაცემა ვერ მოხერხდა' });
  }
});

// Delete property (move to trash)
router.delete('/properties/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const property = await Property.findOne({ _id: req.params.id, ...PROPERTY_NOT_DELETED });
    if (!property) {
      return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა' });
    }

    await softDeletePropertyDoc(property, req.user.id);
    await writeAudit(req.user.id, 'property.deleted', 'property', req.params.id, {
      ownerUserId: String(property.userId),
      softDelete: true,
    });
    res.json({ message: 'განცხადება გადატანილია ნაგვის ყუთში' });
  } catch (error) {
    res.status(500).json({ message: 'წაშლა ვერ მოხერხდა' });
  }
});

// ═══════════════════════════════════════
// ნაგვის ყუთი
// ═══════════════════════════════════════

router.get('/trash', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));

    const filter = { ...PROPERTY_DELETED };
    if (req.query.q) {
      const textOr = await buildPropertyTextSearchOr(String(req.query.q));
      if (textOr.length) {
        filter.$and = [{ $or: textOr }];
      }
    }

    const total = await Property.countDocuments(filter);
    const properties = await Property.find(filter)
      .select('title type dealType price priceCurrency city status photos numericId userId deletedAt deletedBy createdAt')
      .populate('userId', 'name email')
      .populate('deletedBy', 'name email')
      .sort({ deletedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean();

    res.json({
      properties,
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1,
    });
  } catch (error) {
    res.status(500).json({ message: 'ნაგვის ყუთის მიღება ვერ მოხერხდა' });
  }
});

router.post('/trash/:id/restore', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const property = await restorePropertyById(req.params.id);
    if (!property) {
      return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა ნაგვის ყუთში' });
    }
    await writeAudit(req.user.id, 'property.restored', 'property', req.params.id, {
      ownerUserId: String(property.userId),
    });
    res.json({ message: 'განცხადება აღდგა', property });
  } catch (error) {
    res.status(500).json({ message: 'აღდგენა ვერ მოხერხდა' });
  }
});

router.delete('/trash/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const property = await archiveTrashedProperty(req.params.id, req.user.id);
    if (!property) {
      return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა ნაგვის ყუთში' });
    }
    await writeAudit(req.user.id, 'property.archived', 'property', req.params.id, {
      ownerUserId: String(property.userId),
      archived: true,
    });
    res.json({ message: 'განცხადება არქივში გადავიდა. მონაცემები შენარჩუნებულია და აღდგენა შესაძლებელია.' });
  } catch (error) {
    res.status(500).json({ message: 'არქივში გადატანა ვერ მოხერხდა' });
  }
});

router.get('/archive', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const data = await listArchivedProperties({
      page: parseInt(req.query.page, 10) || 1,
      limit: parseInt(req.query.limit, 10) || 20,
      q: req.query.q || '',
    });
    res.json(data);
  } catch (error) {
    res.status(500).json({ message: 'არქივის მიღება ვერ მოხერხდა' });
  }
});

router.post('/archive/:id/restore', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const result = await restoreArchivedProperty(req.params.id);
    if (!result.ok) return res.status(result.status).json({ message: result.message });
    await writeAudit(req.user.id, 'property.restored_from_archive', 'property', req.params.id, {});
    res.json({ message: 'განცხადება არქივიდან აღდგა' });
  } catch (error) {
    res.status(500).json({ message: 'არქივიდან აღდგენა ვერ მოხერხდა' });
  }
});

// ─── დუბლიკატები (ჩავარდნილი ატვირთვების შედეგი) ───

router.get('/duplicates', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const windowMinutes = Math.min(
      1440,
      Math.max(5, parseInt(req.query.windowMinutes, 10) || DEFAULT_DUPLICATE_WINDOW_MINUTES)
    );
    const sinceDays = Math.min(365, Math.max(1, parseInt(req.query.sinceDays, 10) || 90));

    const [groups, photoless] = await Promise.all([
      findDuplicatePropertyGroups({ windowMinutes, sinceDays }),
      findPhotolessProperties({ sinceDays }),
    ]);
    res.json({
      groups,
      photoless,
      windowMinutes,
      sinceDays,
      totalGroups: groups.length,
      totalDuplicates: groups.reduce((sum, g) => sum + g.count - 1, 0),
      totalPhotoless: photoless.length,
    });
  } catch (error) {
    console.error('admin duplicates failed:', error);
    res.status(500).json({ message: 'დუბლიკატების ძებნა ვერ მოხერხდა' });
  }
});

router.post('/duplicates/merge', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { keeperId, duplicateIds } = req.body || {};
    if (!keeperId || !Array.isArray(duplicateIds)) {
      return res.status(400).json({ message: 'keeperId და duplicateIds სავალდებულოა' });
    }

    const result = await mergeDuplicateProperties({
      keeperId,
      duplicateIds,
      adminUserId: req.user.id,
    });
    if (!result.ok) return res.status(400).json({ message: result.message });

    await writeAudit(req.user.id, 'property.duplicates_merged', 'property', keeperId, {
      removedIds: result.removedIds,
      addedPhotos: result.addedPhotos,
    });

    res.json({
      message: `გაერთიანდა: ${result.removedIds.length} დუბლიკატი წაიშალა, ${result.addedPhotos} ფოტო გადმოვიდა`,
      ...result,
    });
  } catch (error) {
    console.error('admin duplicates merge failed:', error);
    res.status(500).json({ message: 'გაერთიანება ვერ მოხერხდა' });
  }
});

// აპინული განცხადებების რიგი (დრაგ-ენდ-დროპ) — პირველი ID = ყველაზე ზემოთ მთავარზე
// უნდა იყოს /:id/pin-მდე, რომ Express-მა "pins" id-ად არ მიიღოს
router.put('/properties/pins/reorder', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds : null;
    if (!orderedIds || orderedIds.length === 0) {
      return res.status(400).json({ message: 'orderedIds აუცილებელია' });
    }
    if (orderedIds.length > 200) {
      return res.status(400).json({ message: 'ძალიან ბევრი ID' });
    }

    const ids = orderedIds.map((id) => String(id)).filter(Boolean);
    const unique = new Set(ids);
    if (unique.size !== ids.length) {
      return res.status(400).json({ message: 'დუბლიკატი ID' });
    }

    const pinned = await Property.find(
      withNotDeleted({ _id: { $in: ids }, pinned: true })
    ).select('_id');
    if (pinned.length !== ids.length) {
      return res.status(400).json({ message: 'ყველა ID უნდა იყოს აპინული განცხადება' });
    }

    const base = Date.now();
    const ops = ids.map((id, index) => ({
      updateOne: {
        filter: { _id: id },
        update: {
          $set: {
            pinOrder: base + (ids.length - index),
            pinnedAt: new Date(base - index),
          },
        },
      },
    }));
    await Property.bulkWrite(ops);

    await writeAudit(req.user.id, 'property.pins_reordered', 'property', 'pins', {
      count: ids.length,
      orderedIds: ids,
    });

    res.json({ ok: true, orderedIds: ids });
  } catch (error) {
    console.error('admin pins reorder failed:', error);
    res.status(500).json({ message: 'რიგის შენახვა ვერ მოხერხდა' });
  }
});

// Pin/Unpin property — აპინული ობიექტები მთავარ გვერდზე პირველ რიგში ჩანს
router.put('/properties/:id/pin', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const pinned = req.body.pinned !== false; // default true
    const update = pinned
      ? { pinned: true, pinnedAt: new Date(), pinOrder: Date.now() }
      : { pinned: false, pinnedAt: null, pinOrder: null };
    const property = await Property.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!property) return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა' });

    await writeAudit(req.user.id, pinned ? 'property.pinned' : 'property.unpinned', 'property', req.params.id);
    res.json(property);
  } catch (error) {
    res.status(500).json({ message: 'განახლება ვერ მოხერხდა' });
  }
});

// ═══════════════════════════════════════
// 3D ტურები — სრული სია, რედაქტირება, წაშლა
// ═══════════════════════════════════════

const TOUR_UUID_RE = /\/v\/([0-9a-f-]{36})/i;

function extractTourUuid(link) {
  if (!link || typeof link !== 'string') return null;
  const match = link.match(TOUR_UUID_RE);
  return match ? match[1].toLowerCase() : null;
}

async function getLinkedTourIdSet() {
  const linkedProps = await Property.find(
    withNotDeleted({ tourLink: { $exists: true, $ne: '' } })
  )
    .select('tourLink')
    .lean();

  const linkedIds = new Set();
  for (const row of linkedProps) {
    const id = extractTourUuid(row.tourLink);
    if (id) linkedIds.add(id);
  }
  return linkedIds;
}

// Published tours in tb_tours that are not linked to any property listing
router.get('/tours/standalone', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const q = String(req.query.q || req.query.search || '').trim();
    const publishedOnly = req.query.published_only !== 'false';
    const sortDir = req.query.sort === 'date_asc' ? 1 : -1;

    const linkedIds = await getLinkedTourIdSet();

    const tourFilter = {};
    if (q) {
      tourFilter.title = {
        $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        $options: 'i',
      };
    }
    if (publishedOnly) {
      tourFilter.published_at = { $nin: [null, ''] };
    }

    const allTours = await TourModel.find(tourFilter)
      .sort({ updated_at: sortDir })
      .lean();

    const standalone = allTours.filter(
      (tour) => !linkedIds.has(String(tour.id || '').toLowerCase())
    );

    const tourIds = standalone.map((tour) => tour.id);
    const sceneCounts = tourIds.length
      ? await SceneModel.aggregate([
          { $match: { tour_id: { $in: tourIds } } },
          { $group: { _id: '$tour_id', count: { $sum: 1 } } },
        ])
      : [];

    const countMap = Object.fromEntries(
      sceneCounts.map((row) => [row._id, row.count])
    );

    const creatorIds = [
      ...new Set(
        standalone
          .map((tour) => tour.created_by_user_id)
          .filter((id) => typeof id === 'string' && id.trim())
      ),
    ];

    const creators = creatorIds.length
      ? await User.find({ _id: { $in: creatorIds } }).select('name email').lean()
      : [];
    const creatorMap = Object.fromEntries(
      creators.map((user) => [String(user._id), user])
    );

    const publicBase = getTourBuilderPublicBase();
    const tours = standalone.map((tour) => {
      const creatorId = tour.created_by_user_id || null;
      const creator = creatorId ? creatorMap[String(creatorId)] : null;
      return {
        id: tour.id,
        title: tour.title,
        slug: tour.slug,
        createdAt: tour.created_at,
        updatedAt: tour.updated_at,
        publishedAt: tour.published_at,
        isPublished: Boolean(tour.published_at),
        sceneCount: countMap[tour.id] || 0,
        tourLink: `${publicBase}/v/${tour.id}`,
        createdBy: creator
          ? {
              id: String(creator._id),
              name: creator.name || null,
              email: creator.email || null,
            }
          : null,
      };
    });

    res.json({ tours, total: tours.length });
  } catch (error) {
    console.error('admin tours standalone:', error);
    res.status(500).json({ message: 'დამოუკიდებელი ტურების მიღება ვერ მოხერხდა' });
  }
});

// Delete a tour record from tb_tours (only when not linked to a listing)
router.delete('/tours/records/:tourId', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const tourId = String(req.params.tourId || '').trim();
    if (!tourId) return res.status(400).json({ message: 'ტურის ID არასწორია' });

    const linked = await Property.findOne(
      withNotDeleted({
        tourLink: { $regex: new RegExp(`/v/${tourId}`, 'i') },
      })
    ).lean();
    if (linked) {
      return res.status(400).json({
        message: 'ტური მიბმულია განცხადებაზე — ჯერ მოხსენი ბმული განცხადებიდან',
      });
    }

    const ok = await deleteTour(tourId, req.user.id);
    if (!ok) return res.status(404).json({ message: 'ტური ვერ მოიძებნა' });

    await writeAudit(req.user.id, 'tour.trashed', 'tour', tourId);
    res.json({ message: '3D ტური ნაგვის ყუთში გადავიდა' });
  } catch (error) {
    console.error('admin tour record delete:', error);
    res.status(500).json({ message: 'წაშლა ვერ მოხერხდა' });
  }
});

router.get('/tours/trash', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 50;
    const q = String(req.query.q || req.query.search || '');
    const data = await listTrashedTours({ page, limit, q });
    res.json(data);
  } catch (error) {
    console.error('admin tour trash list:', error);
    res.status(500).json({ message: 'ნაგვის ყუთის ჩატვირთვა ვერ მოხერხდა' });
  }
});

router.post('/tours/trash/:tourId/restore', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const tourId = String(req.params.tourId || '').trim();
    const result = await restoreTrashedTour(tourId);
    if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
    await writeAudit(req.user.id, 'tour.restored_from_trash', 'tour', tourId);
    res.json({ message: '3D ტური აღდგა', tourId: result.tourId });
  } catch (error) {
    console.error('admin tour trash restore:', error);
    res.status(500).json({ message: 'აღდგენა ვერ მოხერხდა' });
  }
});

// Get all properties that have a 3D tour attached
router.get('/tours', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

    const filter = withNotDeleted({ tourLink: { $exists: true, $ne: '' } });
    const filterQuery = {
      ...req.query,
      q: req.query.q || req.query.search || undefined,
    };
    await applyPropertyQueryFilters(filter, filterQuery);

    const total = await Property.countDocuments(filter);
    const selectFields =
      'title city tbilisiDistrict type dealType price priceCurrency photos status tourLink exteriorLink interiorLink userId createdAt updatedAt';
    let properties;
    if (req.query.sort) {
      const sortedRows = await queryPropertiesSorted(Property, filter, req.query.sort, {
        skip: (pageNum - 1) * limitNum,
        limit: limitNum,
        select: selectFields,
      });
      const ids = sortedRows.map((p) => p._id);
      const populated = ids.length
        ? await Property.find({ _id: { $in: ids } })
            .select(selectFields)
            .populate('userId', 'name email')
            .lean()
        : [];
      const byId = new Map(populated.map((p) => [String(p._id), p]));
      properties = ids.map((id) => byId.get(String(id))).filter(Boolean);
    } else {
      properties = await Property.find(filter)
        .select(selectFields)
        .populate('userId', 'name email')
        .sort({ updatedAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean();
    }

    // ძველი localhost ბმულების ავტომატური გასწორება MongoDB-ში
    for (const p of properties) {
      if (!p.tourLink) continue;
      const fixed = normalizeTourLink(p.tourLink);
      if (fixed !== p.tourLink) {
        await Property.updateOne({ _id: p._id }, { tourLink: fixed });
      }
      p.tourLink = fixed;
    }

    res.json({
      properties,
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1,
    });
  } catch (error) {
    res.status(500).json({ message: '3D ტურების მიღება ვერ მოხერხდა' });
  }
});

// Remove a 3D tour link from a property (does not delete the property)
router.delete('/tours/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const property = await Property.findById(req.params.id);
    if (!property) return res.status(404).json({ message: 'განცხადება ვერ მოიძებნა' });

    const tourUuid = extractTourUuid(property.tourLink);
    if (tourUuid && property.userId) {
      await TourModel.updateOne(
        {
          id: tourUuid,
          $or: [{ created_by_user_id: null }, { created_by_user_id: '' }],
        },
        { $set: { created_by_user_id: String(property.userId) } }
      );
    }

    property.tourLink = '';
    await property.save();

    await writeAudit(req.user.id, 'tour.removed', 'property', req.params.id);
    res.json({ message: '3D ტური წაიშალა განცხადებიდან' });
  } catch (error) {
    res.status(500).json({ message: 'წაშლა ვერ მოხერხდა' });
  }
});

// Get messages/reports
router.get('/messages', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    
    const total = await Message.countDocuments();
    const messages = await Message.find()
      .populate('sender', 'name email')
      .populate('receiver', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);
    
    res.json({
      messages,
      total,
      page,
      pages: Math.ceil(total / limit)
    });
  } catch (error) {
    res.status(500).json({ message: 'შეტყობინებების მიღება ვერ მოხერხდა' });
  }
});

const AUDIT_STATUS_KA = {
  active: 'აქტიური',
  pending: 'მოლოდინში',
  rejected: 'უარყოფილი',
  sold: 'გაყიდული',
};

const AUDIT_VISIBILITY_KA = {
  private: 'პირადი',
  unlisted: 'მხოლოდ ბმულით',
};

const AUDIT_SITE_PAGES = {
  faq: { label: 'კითხვები', href: '/faq' },
  about: { label: 'ჩვენ შესახებ', href: '/about' },
  services: { label: 'მომსახურება', href: '/services' },
  'home-design': { label: 'მთავარი გვერდი', href: '/' },
  branding: { label: 'ლოგო / ბრენდინგი', href: '/' },
};

function isAuditObjectId(value) {
  return /^[a-f0-9]{24}$/i.test(String(value || ''));
}

function auditPropertySubject(property) {
  if (!property) return null;
  const numericId = property.numericId || null;
  const title = property.title || '';
  const deleted = Boolean(property.deletedAt);
  const parts = [];
  if (numericId) parts.push(`#${numericId}`);
  if (title) parts.push(title);
  if (deleted) parts.push('ნაგვის ყუთში');
  else if (AUDIT_STATUS_KA[property.status]) parts.push(AUDIT_STATUS_KA[property.status]);
  const visibility = AUDIT_VISIBILITY_KA[property.listingVisibility];
  if (visibility) parts.push(visibility);
  const search = numericId || title;
  return {
    label: numericId ? `#${numericId}` : (title || 'განცხადება'),
    href: deleted
      ? `/admin/trash?q=${encodeURIComponent(String(search || property._id))}`
      : `/property/${property._id}`,
    detail: parts.join(' · '),
  };
}

async function attachAuditSubjects(logs) {
  const propertyIds = new Set();
  const userIds = new Set();
  for (const log of logs) {
    if (log.targetType === 'property' && isAuditObjectId(log.targetId)) propertyIds.add(String(log.targetId));
    if (isAuditObjectId(log.meta?.propertyId)) propertyIds.add(String(log.meta.propertyId));
    if (isAuditObjectId(log.meta?.ownerUserId)) userIds.add(String(log.meta.ownerUserId));
    if (log.targetType === 'user' && isAuditObjectId(log.targetId)) userIds.add(String(log.targetId));
  }

  const [properties, users] = await Promise.all([
    propertyIds.size
      ? Property.find({ _id: { $in: [...propertyIds] } })
          .select('title numericId status deletedAt listingVisibility')
          .lean()
      : [],
    userIds.size
      ? User.find({ _id: { $in: [...userIds] } }).select('name email').lean()
      : [],
  ]);
  const propertyById = new Map(properties.map((item) => [String(item._id), item]));
  const userById = new Map(users.map((item) => [String(item._id), item]));

  return logs.map((log) => {
    const meta = log.meta || {};
    if (log.action === 'property.pins_reordered' || log.targetId === 'pins') {
      const count = Number(meta.count) || (Array.isArray(meta.orderedIds) ? meta.orderedIds.length : 0);
      return {
        ...log,
        subject: {
          label: 'აპინული სია',
          href: '/admin/properties?pinned=1',
          detail: count ? `${count} აპინული განცხადება` : 'აპინული განცხადებების რიგი',
        },
      };
    }

    if (log.targetType === 'site_content') {
      const page = AUDIT_SITE_PAGES[log.targetId];
      return {
        ...log,
        subject: {
          label: page?.label || log.targetId,
          href: page?.href || null,
          detail: page?.label || '',
        },
      };
    }

    const propertyId = log.targetType === 'property'
      ? String(log.targetId)
      : (isAuditObjectId(meta.propertyId) ? String(meta.propertyId) : '');
    const property = propertyId ? propertyById.get(propertyId) : null;
    const subject = auditPropertySubject(property);
    const extra = [];
    if (meta.sceneName) extra.push(`სცენა: ${meta.sceneName}`);
    if (meta.previousName) extra.push(`იყო: ${meta.previousName}`);
    if (meta.targetSceneName) extra.push(`→ ${meta.targetSceneName}`);
    if (meta.imageRemoved === true) extra.push('ფოტოც წაიშალა');
    if (typeof meta.sceneCount === 'number') extra.push(`${meta.sceneCount} სცენა`);
    const owner = isAuditObjectId(meta.ownerUserId) ? userById.get(String(meta.ownerUserId)) : null;
    if (owner?.name || owner?.email) extra.push(`მფლობელი: ${owner.name || owner.email}`);
    if (log.targetType === 'user') {
      const user = userById.get(String(log.targetId));
      if (user) {
        return {
          ...log,
          subject: {
            label: user.name || user.email || 'მომხმარებელი',
            href: '/admin/users',
            detail: [user.name, user.email].filter(Boolean).join(' · '),
          },
        };
      }
    }
    if (!subject && !extra.length) return log;
    const detail = [subject?.detail, ...extra].filter(Boolean).join(' · ');
    return {
      ...log,
      subject: {
        label: subject?.label || (log.targetType === 'tour' ? '3D ტური' : log.targetId),
        href: subject?.href || null,
        detail,
      },
    };
  });
}

router.get('/audit-logs', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const action = (req.query.action || '').trim();
    const targetType = (req.query.targetType || '').trim();

    const filter = {};
    if (action) filter.action = action;
    if (targetType) filter.targetType = targetType;

    const [total, rows] = await Promise.all([
      AdminAuditLog.countDocuments(filter),
      AdminAuditLog.find(filter)
        .populate('adminId', 'name email')
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .lean(),
    ]);
    const logs = await attachAuditSubjects(rows);

    res.json({
      logs,
      total,
      page: pageNum,
      pages: Math.ceil(total / limitNum) || 1,
    });
  } catch (_error) {
    res.status(500).json({ message: 'ლოგების მიღება ვერ მოხერხდა' });
  }
});

// ═══════════════════════════════════════
// ანალიტიკა — მონიტორინგის ენდპოინტები
// ═══════════════════════════════════════

// მთავარი ანალიტიკის endpoint
router.get('/analytics', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    
    const periodDays = parseAnalyticsPeriodDays(period, 7);
    const startDate = analyticsPeriodStartDate(periodDays);
    
    const matchStage = { createdAt: { $gte: startDate } };
    
    // 1. მთლიანი ვიზიტები
    const totalViews = await PageView.countDocuments(matchStage);
    
    // 2. უნიკალური ვიზიტორები (sessionId-ით)
    const uniqueVisitors = await PageView.distinct('sessionId', matchStage);
    const uniqueCount = uniqueVisitors.filter(s => s).length;
    
    // 3. მოწყობილობების სტატისტიკა
    const deviceStats = await PageView.aggregate([
      { $match: matchStage },
      { $group: { _id: '$device', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);
    
    // 4. ბრაუზერების სტატისტიკა
    const browserStats = await PageView.aggregate([
      { $match: matchStage },
      { $group: { _id: '$browser', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);
    
    // 5. ოპერაციული სისტემების სტატისტიკა
    const osStats = await PageView.aggregate([
      { $match: matchStage },
      { $group: { _id: '$os', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);
    
    // 6. ყველაზე პოპულარული გვერდები
    const topPages = await PageView.aggregate([
      { $match: matchStage },
      { $group: { _id: '$path', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 }
    ]);
    
    // 7. ყველაზე ნახვადი ობიექტები
    const topProperties = await PageView.aggregate([
      { $match: { ...matchStage, propertyId: { $ne: null } } },
      { $group: { _id: '$propertyId', views: { $sum: 1 }, uniqueSessions: { $addToSet: '$sessionId' } } },
      { $addFields: { uniqueViews: { $size: '$uniqueSessions' } } },
      { $sort: { views: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'properties', localField: '_id', foreignField: '_id', as: 'property' } },
      { $unwind: { path: '$property', preserveNullAndEmptyArrays: true } },
      { $project: { views: 1, uniqueViews: 1, 'property.title': 1, 'property.city': 1, 'property.price': 1, 'property.photos': 1, 'property.mainPhoto': 1 } }
    ]);
    
    // 8. ყველაზე ნახვადი აგენტები
    const topAgents = await PageView.aggregate([
      { $match: { ...matchStage, agentId: { $ne: null } } },
      { $group: { _id: '$agentId', views: { $sum: 1 } } },
      { $sort: { views: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'agents', localField: '_id', foreignField: '_id', as: 'agent' } },
      { $unwind: { path: '$agent', preserveNullAndEmptyArrays: true } },
      { $project: { views: 1, 'agent.name': 1, 'agent.verified': 1, 'agent.photo': 1 } }
    ]);
    
    // 9. დღიური სტატისტიკა (გრაფიკისთვის)
    const dailyViews = await PageView.aggregate([
      { $match: matchStage },
      { $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        views: { $sum: 1 },
        uniqueSessions: { $addToSet: '$sessionId' }
      }},
      { $addFields: { uniqueVisitors: { $size: '$uniqueSessions' } } },
      { $project: { uniqueSessions: 0 } },
      { $sort: { _id: 1 } }
    ]);
    
    // 10. საათობრივი განაწილება (დღეს)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const hourlyToday = await PageView.aggregate([
      { $match: { createdAt: { $gte: today } } },
      { $group: {
        _id: { $hour: '$createdAt' },
        count: { $sum: 1 }
      }},
      { $sort: { _id: 1 } }
    ]);
    
    // 11. რეფერერების სტატისტიკა
    const referrerStats = await PageView.aggregate([
      { $match: { ...matchStage, referrer: { $ne: '' } } },
      { $group: { _id: '$referrer', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 }
    ]);

    // 12. ვიზიტორების გეოგრაფია — ქვეყნები (IP-ით)
    const countryStats = await PageView.aggregate([
      { $match: { ...matchStage, country: { $nin: ['', 'Local'] } } },
      {
        $group: {
          _id: '$country',
          code: { $first: '$countryCode' },
          count: { $sum: 1 },
          uniqueSessions: { $addToSet: '$sessionId' },
        },
      },
      {
        $project: {
          _id: 1,
          code: 1,
          count: 1,
          uniqueVisitors: { $size: '$uniqueSessions' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 20 },
    ]);

    // 13. ვიზიტორების გეოგრაფია — ქალაქები (IP-ით)
    const cityStats = await PageView.aggregate([
      { $match: { ...matchStage, city: { $nin: ['', 'Localhost'] } } },
      {
        $group: {
          _id: '$city',
          country: { $first: '$country' },
          countryCode: { $first: '$countryCode' },
          region: { $first: '$region' },
          count: { $sum: 1 },
          uniqueSessions: { $addToSet: '$sessionId' },
        },
      },
      {
        $project: {
          _id: 1,
          country: 1,
          countryCode: 1,
          region: 1,
          count: 1,
          uniqueVisitors: { $size: '$uniqueSessions' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 25 },
    ]);

    const agentPortfolioStats = await getAgentPortfolioStats(matchStage);
    
    res.json({
      period: periodDays,
      totalViews,
      uniqueVisitors: uniqueCount,
      deviceStats,
      browserStats,
      osStats,
      topPages,
      topProperties,
      topAgents,
      dailyViews,
      hourlyToday,
      referrerStats,
      countryStats,
      cityStats,
      agentPortfolioStats,
    });
  } catch (error) {
    console.error('Analytics error:', error);
    res.status(500).json({ message: 'ანალიტიკის მიღება ვერ მოხერხდა' });
  }
});

// სერჩის ანალიტიკა — ცალკე endpoint
router.get('/analytics/search', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const { period = '7d' } = req.query;
    const periodDays = period === '30d' ? 30 : period === '90d' ? 90 : 7;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - periodDays);
    startDate.setHours(0, 0, 0, 0);

    const matchStage = { createdAt: { $gte: startDate } };
    const searchStats = await getSearchAnalyticsStats(matchStage);

    res.json({ period: periodDays, searchStats });
  } catch (error) {
    console.error('Search analytics error:', error);
    res.status(500).json({ message: 'სერჩის ანალიტიკის მიღება ვერ მოხერხდა' });
  }
});

/** FAQ კონტენტი — ადმინი */
router.get('/content/faq', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureFaqContent();
    res.json(faqPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/admin/content/faq:', error);
    res.status(500).json({ message: 'FAQ კონტენტის მიღება ვერ მოხერხდა' });
  }
});

router.put('/content/faq', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const items = normalizeFaqItems(req.body?.items);
    if (items.length === 0) {
      return res.status(400).json({ message: 'მინიმუმ ერთი FAQ პუნქტი საჭიროა' });
    }
    const emptyKa = items.some((it) => !it.question.ka.trim() || !it.answer.ka.trim());
    if (emptyKa) {
      return res.status(400).json({ message: 'ყველა პუნქტს სჭირდება ქართული კითხვა და პასუხი' });
    }

    const doc = await ensureFaqContent();
    doc.faqItems = items;
    doc.updatedBy = req.user.id;
    await doc.save();
    await writeAudit(req.user.id, 'update_site_content', 'site_content', 'faq', {
      itemCount: items.length,
    });
    res.json(faqPublicPayload(doc));
  } catch (error) {
    console.error('PUT /api/admin/content/faq:', error);
    res.status(500).json({ message: 'FAQ შენახვა ვერ მოხერხდა' });
  }
});

/** About კონტენტი — ადმინი */
router.get('/content/about', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureAboutContent();
    res.json(aboutPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/admin/content/about:', error);
    res.status(500).json({ message: 'About კონტენტის მიღება ვერ მოხერხდა' });
  }
});

router.put('/content/about', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const byLang = normalizeAboutByLang(req.body?.byLang);
    if (!byLang.ka.title.trim() || !byLang.ka.intro.trim()) {
      return res.status(400).json({ message: 'ქართულ ვერსიას სჭირდება სათაური და აღწერა' });
    }

    const doc = await ensureAboutContent();
    doc.aboutByLang = byLang;
    doc.updatedBy = req.user.id;
    await doc.save();
    await writeAudit(req.user.id, 'update_site_content', 'site_content', 'about', {});
    res.json(aboutPublicPayload(doc));
  } catch (error) {
    console.error('PUT /api/admin/content/about:', error);
    res.status(500).json({ message: 'About შენახვა ვერ მოხერხდა' });
  }
});

/** Services კონტენტი — ადმინი */
router.get('/content/services', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureServicesContent();
    res.json(servicesAdminPayload(doc));
  } catch (error) {
    console.error('GET /api/admin/content/services:', error);
    res.status(500).json({ message: 'მომსახურებების კონტენტის მიღება ვერ მოხერხდა' });
  }
});

router.put('/content/services', requireAuth, adminMiddleware, async (req, res) => {
  try {
    let normalized = normalizeServicesContent({
      page: req.body?.page,
      sections: req.body?.sections,
    });
    if (normalized.sections.length === 0) {
      return res.status(400).json({ message: 'მინიმუმ ერთი მომსახურება საჭიროა' });
    }
    if (!normalized.page.title.ka.trim() || !normalized.page.lead.ka.trim()) {
      return res.status(400).json({ message: 'ქართულ ვერსიას სჭირდება გვერდის სათაური და აღწერა' });
    }
    const emptyKa = normalized.sections.some(
      (it) => !it.hidden && (!it.title.ka.trim() || !it.body.ka.trim())
    );
    if (emptyKa) {
      return res.status(400).json({
        message: 'გამოქვეყნებულ მომსახურებებს სჭირდება ქართული სათაური და ტექსტი (ან დამალე)',
      });
    }

    normalized = await resolveServicesMediaUrls(normalized);

    const doc = await ensureServicesContent();
    doc.servicesPage = normalized.page;
    doc.servicesSections = normalized.sections;
    doc.markModified('servicesSections');
    doc.updatedBy = req.user.id;
    await doc.save();
    await writeAudit(req.user.id, 'update_site_content', 'site_content', 'services', {
      sectionCount: normalized.sections.length,
      hiddenCount: normalized.sections.filter((s) => s.hidden).length,
    });
    res.json(servicesAdminPayload(doc));
  } catch (error) {
    console.error('PUT /api/admin/content/services:', error);
    res.status(500).json({ message: 'მომსახურებების შენახვა ვერ მოხერხდა' });
  }
});

const SERVICE_VIDEO_MIME = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);
const SERVICE_VIDEO_MAX = 300 * 1024 * 1024;
const SERVICE_IMAGE_MAX = 10 * 1024 * 1024;

const uploadServicesMedia = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').replace(/[^.a-z0-9]/gi, '').slice(0, 8);
      cb(null, `svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    },
  }),
  limits: { fileSize: SERVICE_VIDEO_MAX, files: 1 },
  fileFilter: (_req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    if (mime.startsWith('image/') || SERVICE_VIDEO_MIME.has(mime)) cb(null, true);
    else cb(new Error('დასაშვებია სურათი ან ვიდეო (MP4, WebM, MOV)'));
  },
});

/** მომსახურების ფოტო → Cloudinary */
router.post('/content/services/media', requireAuth, adminMiddleware, (req, res) => {
  uploadServicesMedia.single('file')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ message: 'ფაილი ძალიან დიდია (სურათი 10 MB, ვიდეო 300 MB)' });
      }
      console.error('POST /api/admin/content/services/media multer:', err);
      return res.status(400).json({ message: err.message || 'ფაილის ატვირთვა ვერ მოხერხდა' });
    }
    try {
      if (!req.file?.path) {
        return res.status(400).json({ message: 'ფაილი არ არის მიღებული' });
      }
      const mime = String(req.file.mimetype || '').toLowerCase();
      const isVideo = SERVICE_VIDEO_MIME.has(mime);
      const maxBytes = isVideo ? SERVICE_VIDEO_MAX : SERVICE_IMAGE_MAX;
      if (req.file.size > maxBytes) {
        return res.status(413).json({
          message: isVideo ? 'ვიდეო ძალიან დიდია (მაქს. 300 MB)' : 'სურათი ძალიან დიდია (მაქს. 10 MB)',
        });
      }
      const buffer = await fs.promises.readFile(req.file.path);
      const ext = extFromUpload(req.file);
      const url = await uploadImageBuffer(buffer, {
        folder: 'vrgeorgia/services',
        contentType: mime || (isVideo ? 'video/mp4' : 'image/jpeg'),
        ext,
        resourceType: isVideo ? 'video' : 'image',
      });
      if (!url) {
        return res.status(500).json({ message: 'მედიის URL არ დააბრუნა' });
      }

      res.json({
        url,
        kind: isVideo ? 'video' : 'image',
        publicId: null,
      });
    } catch (error) {
      console.error('POST /api/admin/content/services/media:', error);
      res.status(500).json({
        message: error?.message || 'მომსახურების ფოტოს ატვირთვა ვერ მოხერხდა',
      });
    } finally {
      if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
    }
  });
});

const LOGO_MIME_OK = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/avif',
  'image/bmp',
  'image/heic',
  'image/heif',
  'application/octet-stream',
]);

const LOGO_EXT_OK = /\.(png|jpe?g|gif|webp|svg|ico|avif|bmp|heic|heif)$/i;

const uploadBrandingMedia = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const name = String(file.originalname || '');
    if (mime.startsWith('image/') || LOGO_MIME_OK.has(mime) || LOGO_EXT_OK.test(name)) {
      cb(null, true);
      return;
    }
    cb(new Error('ლოგოსთვის მხარდაჭერილია სურათის ფორმატები (PNG, JPG, SVG, WebP, GIF, ICO და სხვ.)'));
  },
});

router.get('/content/branding', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureBrandingContent();
    res.json(brandingPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/admin/content/branding:', error);
    res.status(500).json({ message: 'ბრენდინგის მიღება ვერ მოხერხდა' });
  }
});

router.put('/content/branding', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const normalized = normalizeBranding(req.body || {});
    const doc = await ensureBrandingContent();
    doc.branding = normalized;
    doc.updatedBy = req.user.id;
    await doc.save();
    await writeAudit(req.user.id, 'update_site_content', 'site_content', 'branding', {
      hasLogo: Boolean(normalized.logoUrl),
    });
    res.json(brandingPublicPayload(doc));
  } catch (error) {
    console.error('PUT /api/admin/content/branding:', error);
    res.status(500).json({ message: 'ბრენდინგის შენახვა ვერ მოხერხდა' });
  }
});

/** საიტის ლოგო → Cloudinary (ნებისმიერი სურათის ფორმატი) */
router.post('/content/branding/media', requireAuth, adminMiddleware, (req, res) => {
  uploadBrandingMedia.single('file')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ message: 'ფაილი ძალიან დიდია (მაქს. 10 MB)' });
      }
      console.error('POST /api/admin/content/branding/media multer:', err);
      return res.status(400).json({ message: err.message || 'ფაილის ატვირთვა ვერ მოხერხდა' });
    }
    try {
      if (!req.file?.buffer) {
        return res.status(400).json({ message: 'ფაილი არ არის მიღებული' });
      }
      const ext = extFromUpload(req.file);
      const url = await uploadImageBuffer(req.file.buffer, {
        folder: 'vrgeorgia/branding',
        contentType: req.file.mimetype || 'application/octet-stream',
        ext,
        resourceType: 'auto',
      });
      if (!url) {
        return res.status(500).json({ message: 'მედიის URL არ დააბრუნა' });
      }

      res.json({
        url,
        publicId: null,
        format: ext,
      });
    } catch (error) {
      console.error('POST /api/admin/content/branding/media:', error);
      res.status(500).json({
        message: error?.message || 'ლოგოს ატვირთვა ვერ მოხერხდა',
      });
    }
  });
});

const uploadHomeDesignMedia = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

/** Homepage Design Mode — ადმინი */
router.get('/content/home-design', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureHomeDesignContent();
    res.json(homeDesignAdminPayload(doc));
  } catch (error) {
    console.error('GET /api/admin/content/home-design:', error);
    res.status(500).json({ message: 'მთავარი გვერდის დიზაინის მიღება ვერ მოხერხდა' });
  }
});

router.put('/content/home-design', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const layout = normalizeHomeDesignLayout(req.body?.layout);
    if (!layout) {
      return res.status(400).json({ message: 'დიზაინის layout საჭიროა' });
    }

    const doc = await ensureHomeDesignContent();
    doc.layout = layout;
    doc.updatedBy = req.user.id;
    doc.markModified('layout');
    await doc.save();
    await writeAudit(req.user.id, 'update_site_content', 'site_content', 'home-design', {
      version: layout.version ?? null,
    });
    res.json(homeDesignAdminPayload(doc));
  } catch (error) {
    console.error('PUT /api/admin/content/home-design:', error);
    res.status(500).json({ message: 'მთავარი გვერდის დიზაინის შენახვა ვერ მოხერხდა' });
  }
});

/** შენახული დეფაულტები (პრესეტები) */
router.get('/content/home-design/presets', requireAuth, adminMiddleware, async (_req, res) => {
  try {
    const doc = await ensureHomeDesignContent();
    res.json({
      presets: normalizeHomeDesignPresets(doc.presets),
      maxPresets: MAX_HOME_DESIGN_PRESETS,
    });
  } catch (error) {
    console.error('GET /api/admin/content/home-design/presets:', error);
    res.status(500).json({ message: 'პრესეტების მიღება ვერ მოხერხდა' });
  }
});

router.post('/content/home-design/presets', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const layout = normalizeHomeDesignLayout(req.body?.layout);
    if (!layout) {
      return res.status(400).json({ message: 'layout საჭიროა' });
    }
    const name = String(req.body?.name || '').trim().slice(0, PRESET_NAME_MAX);
    if (!name) {
      return res.status(400).json({ message: 'სახელი საჭიროა' });
    }

    const doc = await ensureHomeDesignContent();
    const presets = normalizeHomeDesignPresets(doc.presets);
    if (presets.length >= MAX_HOME_DESIGN_PRESETS) {
      return res.status(400).json({
        message: `მაქსიმუმ ${MAX_HOME_DESIGN_PRESETS} დეფაულტი. წაშალე ძველი და სცადე თავიდან.`,
      });
    }

    const now = new Date().toISOString();
    const preset = {
      id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      layout,
      createdAt: now,
      updatedAt: now,
    };
    presets.push(preset);
    doc.presets = presets;
    doc.updatedBy = req.user.id;
    doc.markModified('presets');
    await doc.save();
    await writeAudit(req.user.id, 'create_home_design_preset', 'site_content', 'home-design', {
      presetId: preset.id,
      name: preset.name,
    });
    res.status(201).json({
      preset,
      presets,
      maxPresets: MAX_HOME_DESIGN_PRESETS,
    });
  } catch (error) {
    console.error('POST /api/admin/content/home-design/presets:', error);
    res.status(500).json({ message: 'დეფაულტის შენახვა ვერ მოხერხდა' });
  }
});

router.put('/content/home-design/presets/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const presetId = String(req.params.id || '').trim();
    if (!presetId) return res.status(400).json({ message: 'preset id საჭიროა' });

    const doc = await ensureHomeDesignContent();
    const presets = normalizeHomeDesignPresets(doc.presets);
    const idx = presets.findIndex((p) => p.id === presetId);
    if (idx < 0) return res.status(404).json({ message: 'დეფაულტი ვერ მოიძებნა' });

    const nextName =
      req.body?.name !== undefined
        ? String(req.body.name || '').trim().slice(0, PRESET_NAME_MAX)
        : presets[idx].name;
    if (!nextName) {
      return res.status(400).json({ message: 'სახელი ცარიელი არ შეიძლება' });
    }

    const nextLayout =
      req.body?.layout !== undefined
        ? normalizeHomeDesignLayout(req.body.layout)
        : presets[idx].layout;
    if (!nextLayout) {
      return res.status(400).json({ message: 'layout არასწორია' });
    }

    presets[idx] = {
      ...presets[idx],
      name: nextName,
      layout: nextLayout,
      updatedAt: new Date().toISOString(),
    };
    doc.presets = presets;
    doc.updatedBy = req.user.id;
    doc.markModified('presets');
    await doc.save();
    await writeAudit(req.user.id, 'update_home_design_preset', 'site_content', 'home-design', {
      presetId,
    });
    res.json({
      preset: presets[idx],
      presets,
      maxPresets: MAX_HOME_DESIGN_PRESETS,
    });
  } catch (error) {
    console.error('PUT /api/admin/content/home-design/presets/:id:', error);
    res.status(500).json({ message: 'დეფაულტის განახლება ვერ მოხერხდა' });
  }
});

router.delete('/content/home-design/presets/:id', requireAuth, adminMiddleware, async (req, res) => {
  try {
    const presetId = String(req.params.id || '').trim();
    if (!presetId) return res.status(400).json({ message: 'preset id საჭიროა' });

    const doc = await ensureHomeDesignContent();
    const presets = normalizeHomeDesignPresets(doc.presets);
    const next = presets.filter((p) => p.id !== presetId);
    if (next.length === presets.length) {
      return res.status(404).json({ message: 'დეფაულტი ვერ მოიძებნა' });
    }
    doc.presets = next;
    doc.updatedBy = req.user.id;
    doc.markModified('presets');
    await doc.save();
    await writeAudit(req.user.id, 'delete_home_design_preset', 'site_content', 'home-design', {
      presetId,
    });
    res.json({ presets: next, maxPresets: MAX_HOME_DESIGN_PRESETS });
  } catch (error) {
    console.error('DELETE /api/admin/content/home-design/presets/:id:', error);
    res.status(500).json({ message: 'დეფაულტის წაშლა ვერ მოხერხდა' });
  }
});

/** Design Mode მედია → mediaStorage (R2 როცა MEDIA_PROVIDER=r2) */
router.post(
  '/content/home-design/media',
  requireAuth,
  adminMiddleware,
  (req, res) => {
    uploadHomeDesignMedia.single('file')(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ message: 'ფაილი ძალიან დიდია (მაქს. 15 MB)' });
        }
        console.error('POST /api/admin/content/home-design/media multer:', err);
        return res.status(400).json({ message: err.message || 'ფაილის ატვირთვა ვერ მოხერხდა' });
      }
      try {
        if (!req.file?.buffer) {
          return res.status(400).json({ message: 'ფაილი არ არის მიღებული' });
        }
        const mime = String(req.file.mimetype || '');
        const resourceType = mime.startsWith('video/') ? 'video' : 'auto';
        const ext = extFromUpload(req.file);
        const url = await uploadImageBuffer(req.file.buffer, {
          folder: 'vrgeorgia/home-design',
          contentType: mime || 'application/octet-stream',
          ext,
          resourceType,
        });
        if (!url) {
          return res.status(500).json({ message: 'მედიის URL არ დააბრუნა' });
        }

        let kind = 'image';
        if (mime === 'image/gif' || /\.gif$/i.test(req.file.originalname || '')) kind = 'gif';
        else if (mime.startsWith('video/')) kind = 'video';

        res.json({
          url,
          kind,
          resourceType,
          publicId: null,
        });
      } catch (error) {
        console.error('POST /api/admin/content/home-design/media:', error);
        res.status(500).json({
          message: error?.message || 'დიზაინის მედიის ატვირთვა ვერ მოხერხდა',
        });
      }
    });
  }
);

export default router;
