import express from 'express';
import {
  ensureFaqContent,
  ensureAboutContent,
  ensureHomeDesignContent,
  ensureServicesContent,
  ensureBrandingContent,
  faqPublicPayload,
  aboutPublicPayload,
  homeDesignPublicPayload,
  servicesPublicPayload,
  brandingPublicPayload,
} from '../utils/siteContentService.js';
import {
  needsExternalMediaResolve,
  resolveExternalMediaUrl,
} from '../utils/resolveExternalMediaUrl.js';

const router = express.Router();

/** Tenor/Giphy page URL → direct CDN media URL */
router.post('/resolve-media', async (req, res) => {
  try {
    const raw = String(req.body?.url || '').trim();
    if (!raw) {
      return res.status(400).json({ message: 'URL is required' });
    }
    const result = await resolveExternalMediaUrl(raw);
    res.json(result);
  } catch (error) {
    const status = Number(error?.status) || 500;
    console.error('POST /api/content/resolve-media:', error?.message || error);
    res.status(status).json({
      message: error?.message || 'Media URL resolve failed',
    });
  }
});

async function resolveServiceSectionMedia(section) {
  if (!section || typeof section !== 'object') return section;
  let imageUrl = String(section.imageUrl || '').trim();
  if (imageUrl && needsExternalMediaResolve(imageUrl)) {
    try {
      const r = await resolveExternalMediaUrl(imageUrl);
      if (r?.url) imageUrl = r.url;
    } catch {
      /* keep original */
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
}

router.get('/faq', async (_req, res) => {
  try {
    const doc = await ensureFaqContent();
    res.json(faqPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/content/faq:', error);
    res.status(500).json({ message: 'FAQ კონტენტის მიღება ვერ მოხერხდა' });
  }
});

router.get('/about', async (_req, res) => {
  try {
    const doc = await ensureAboutContent();
    res.json(aboutPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/content/about:', error);
    res.status(500).json({ message: 'About კონტენტის მიღება ვერ მოხერხდა' });
  }
});

router.get('/services', async (_req, res) => {
  try {
    const doc = await ensureServicesContent();
    const payload = servicesPublicPayload(doc);
    payload.sections = await Promise.all(
      (payload.sections || []).map((section) => resolveServiceSectionMedia(section))
    );
    res.json(payload);
  } catch (error) {
    console.error('GET /api/content/services:', error);
    res.status(500).json({ message: 'მომსახურებების კონტენტის მიღება ვერ მოხერხდა' });
  }
});

/** Homepage Design Mode layout — საჯარო (ყველა ვიზიტორი) */
router.get('/home-design', async (_req, res) => {
  try {
    const doc = await ensureHomeDesignContent();
    res.json(homeDesignPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/content/home-design:', error);
    res.status(500).json({ message: 'მთავარი გვერდის დიზაინის მიღება ვერ მოხერხდა' });
  }
});

/** საიტის ლოგო / ბრენდინგი — საჯარო */
router.get('/branding', async (_req, res) => {
  try {
    const doc = await ensureBrandingContent();
    res.json(brandingPublicPayload(doc));
  } catch (error) {
    console.error('GET /api/content/branding:', error);
    res.status(500).json({ message: 'ბრენდინგის მიღება ვერ მოხერხდა' });
  }
});

export default router;
