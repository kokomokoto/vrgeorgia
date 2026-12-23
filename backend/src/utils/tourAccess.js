import { Property } from '../models/Property.js';
import { User } from '../models/User.js';
import { getTour, listTours } from '../services/tour/tourDb.js';
import { withNotDeleted } from './propertySoftDelete.js';
import { isAdminRole } from './userRoles.js';

const TOUR_ID_RE = /\/v\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** ტურის UUID ბმულიდან, თუ ბმული /v/{id} ფორმატისაა */
export function tourIdFromLink(link) {
  const match = String(link || '').match(TOUR_ID_RE);
  return match ? match[1].toLowerCase() : '';
}

async function loadActor(userId) {
  if (!userId) return null;
  const user = await User.findById(userId).select('role').lean();
  if (!user) return null;
  return {
    id: String(userId),
    admin: isAdminRole(user.role),
  };
}

/**
 * ადმინი, ტურის შემქმნელი, ან იმ განცხადების მფლობელი, რომელზეც ტური მიბმულია.
 * უცნობი ან წაშლილი მომხმარებელი ტურს ვერ მართავს.
 */
export async function userCanManageTour(userId, tourId) {
  const actor = await loadActor(userId);
  if (!actor || !tourId) return false;
  if (actor.admin) return true;

  const tour = await getTour(tourId);
  if (!tour) return false;
  if (tour.created_by_user_id && String(tour.created_by_user_id) === actor.id) {
    return true;
  }

  const escaped = String(tourId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const property = await Property.findOne(
    withNotDeleted({
      userId: actor.id,
      tourLink: { $regex: new RegExp(`/v/${escaped}`, 'i') },
    })
  )
    .select('_id')
    .lean();
  return Boolean(property);
}

/** ადმინი ხედავს ყველა ტურს; სხვა მომხმარებელი — მხოლოდ საკუთარს */
export async function listToursForUser(userId) {
  const actor = await loadActor(userId);
  if (!actor) return [];
  const tours = await listTours();
  if (actor.admin) return tours;

  const properties = await Property.find(
    withNotDeleted({
      userId: actor.id,
      tourLink: { $exists: true, $nin: [null, ''] },
    })
  )
    .select('tourLink')
    .lean();
  const linked = new Set(properties.map((row) => tourIdFromLink(row.tourLink)).filter(Boolean));

  return tours.filter((tour) => {
    if (tour.created_by_user_id && String(tour.created_by_user_id) === actor.id) return true;
    return linked.has(String(tour.id).toLowerCase());
  });
}