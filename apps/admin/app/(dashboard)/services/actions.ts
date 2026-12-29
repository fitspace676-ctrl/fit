'use server';

import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import {
  Permission,
  createPackagePlanSchema,
  createServiceCategorySchema,
  createServiceSchema,
  roleHasPermission,
  updatePackagePlanSchema,
  updateServiceSchema,
  type CreateServiceCategoryInput,
  type CreateServiceInput,
  type ServiceCategory,
  type ServiceStaffOption,
  type UpdateServiceData,
} from '@fit/types';
import {
  ApiError,
  archiveService,
  createPackagePlan,
  createService,
  createServiceCategory,
  createUpload,
  deactivatePackagePlan,
  deleteService,
  deleteServiceCategory,
  fetchPackagePlan,
  fetchServiceCategories,
  fetchServiceStaff,
  reactivatePackagePlan,
  restoreService,
  updatePackagePlan,
  updateService,
  type SignedUploadResponse,
} from '@/lib/api';
import { getServerSession } from '@/lib/session';

/** Discriminated result returned to the client component — never throws across the boundary. */
export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

async function sessionHas(permission: Permission): Promise<boolean> {
  const session = await getServerSession();
  return session !== null && roleHasPermission(session.role, permission);
}

/** Map a thrown API error to a short, staff-facing message. */
async function toMessage(error: unknown): Promise<string> {
  if (error instanceof ApiError) {
    switch (error.message) {
      case 'SERVICE_NOT_FOUND':
        return 'That service no longer exists. Refresh the page.';
      case 'SERVICE_STAFF_INVALID':
        return 'Pick a staff member of this gym.';
      case 'SERVICE_STAFF_NOT_TRAINER':
        return 'A personal-training service needs a staff member with a trainer profile.';
      case 'SERVICE_CATEGORY_INVALID':
        return "Pick one of this gym's categories.";
      case 'SERVICE_CATEGORY_EXISTS':
        return 'A category with that name already exists.';
      case 'SERVICE_CATEGORY_IN_USE':
        return 'Move its services to another category before deleting it.';
      case 'SERVICE_CATEGORY_NOT_FOUND':
        return 'That category no longer exists. Refresh the page.';
      case 'SERVICE_NOT_ARCHIVED':
        return 'Archive the service before deleting it.';
      case 'SERVICE_HAS_SESSIONS':
        return 'This service has booked or completed sessions and cannot be deleted.';
      case 'SERVICE_HAS_PACKS':
        return (await getTranslations('admin.services.packs.errors'))('serviceHasPacks');
      default:
        return `Request failed (${error.status}): ${error.message}`;
    }
  }
  return error instanceof Error ? error.message : 'Unexpected error';
}

export async function createServiceAction(
  input: CreateServiceInput,
): Promise<ActionResult<{ id: string }>> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  const parsed = createServiceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid service details' };
  }
  try {
    const service = await createService(parsed.data);
    revalidatePath('/services');
    return { ok: true, data: { id: service.id } };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function updateServiceAction(
  id: string,
  input: UpdateServiceData,
): Promise<ActionResult> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  const parsed = updateServiceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid service details' };
  }
  try {
    await updateService(id, parsed.data);
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function archiveServiceAction(id: string): Promise<ActionResult> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  try {
    await archiveService(id);
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function restoreServiceAction(id: string): Promise<ActionResult> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  try {
    await restoreService(id);
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function deleteServiceAction(id: string): Promise<ActionResult> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  try {
    await deleteService(id);
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

/**
 * Mint a presigned R2 `PUT` URL for a service cover image (`{gymId}/services/…`).
 * Same flow as the class cover: the browser sends the bytes straight to R2 and
 * only the resulting public URL is persisted on the service.
 */
export async function requestServiceCoverUploadAction(input: {
  contentType: string;
  contentLength: number;
  fileName?: string;
}): Promise<ActionResult<SignedUploadResponse>> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  try {
    return { ok: true, data: await createUpload({ ...input, entity: 'services' }) };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

/** The staff picker's options, fetched by the drawer when it opens. */
export async function fetchServiceStaffAction(): Promise<ActionResult<ServiceStaffOption[]>> {
  if (!(await sessionHas(Permission.ProductRead))) return { ok: false, error: 'Not authorized' };
  try {
    return { ok: true, data: (await fetchServiceStaff()).data };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

/** The gym's categories, for the form's picker and the drawer's category panel. */
export async function fetchServiceCategoriesAction(): Promise<ActionResult<ServiceCategory[]>> {
  if (!(await sessionHas(Permission.ProductRead))) return { ok: false, error: 'Not authorized' };
  try {
    return { ok: true, data: (await fetchServiceCategories()).data };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function createServiceCategoryAction(
  input: CreateServiceCategoryInput,
): Promise<ActionResult<ServiceCategory>> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  const parsed = createServiceCategorySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid category' };
  }
  try {
    const category = await createServiceCategory(parsed.data);
    revalidatePath('/services');
    return { ok: true, data: category };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

export async function deleteServiceCategoryAction(id: string): Promise<ActionResult> {
  if (!(await sessionHas(Permission.ProductWrite))) return { ok: false, error: 'Not authorized' };
  try {
    await deleteServiceCategory(id);
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await toMessage(error) };
  }
}

/** What the pack drawer edits; everything else about the plan keeps its value. */
export interface ServicePackInput {
  name: string;
  serviceId: string;
  sessionCount: number;
  priceAmount: number;
  creditValidityDays: number;
}

async function packErrorMessage(error: unknown): Promise<string> {
  const t = await getTranslations('admin.services.packs.errors');
  if (error instanceof ApiError) {
    switch (error.message) {
      case 'PACKAGE_PLAN_NOT_FOUND':
        return t('notFound');
      case 'SERVICE_INVALID':
        return t('serviceInvalid');
      case 'PACK_SESSIONS_REQUIRED':
      case 'PACK_VALIDITY_REQUIRED':
        return t('invalid');
      default:
        return t('failed', { status: error.status, message: error.message });
    }
  }
  return error instanceof Error ? error.message : t('failed', { status: 0, message: '' });
}

/**
 * Create (`id` null) or edit a pack of sessions with one service. It is a
 * one-time package plan; an edit re-sends the plan's own description, features and
 * branch, because the API writes the whole profile and this form shows only part.
 */
export async function saveServicePackAction(
  id: string | null,
  input: ServicePackInput,
): Promise<ActionResult<{ id: string }>> {
  const t = await getTranslations('admin.services.packs.errors');
  if (!(await sessionHas(Permission.PackageWrite))) return { ok: false, error: t('notAuthorized') };
  const fields = { ...input, billingInterval: 'ONE_TIME' as const };
  try {
    if (id === null) {
      const parsed = createPackagePlanSchema.safeParse({ ...fields, locationId: null });
      if (!parsed.success) return { ok: false, error: t('invalid') };
      const plan = await createPackagePlan(parsed.data);
      revalidatePath('/services');
      return { ok: true, data: { id: plan.id } };
    }
    const current = await fetchPackagePlan(id);
    const parsed = updatePackagePlanSchema.safeParse({
      ...fields,
      description: current.description,
      features: current.features,
      popular: current.popular,
      locationId: current.locationId,
    });
    if (!parsed.success) return { ok: false, error: t('invalid') };
    await updatePackagePlan(id, parsed.data);
    revalidatePath('/services');
    return { ok: true, data: { id } };
  } catch (error) {
    return { ok: false, error: await packErrorMessage(error) };
  }
}

/** Take a pack off sale, or put it back. Packs already sold keep working. */
export async function setServicePackActiveAction(
  id: string,
  active: boolean,
): Promise<ActionResult> {
  const t = await getTranslations('admin.services.packs.errors');
  if (!(await sessionHas(Permission.PackageWrite))) return { ok: false, error: t('notAuthorized') };
  try {
    await (active ? reactivatePackagePlan(id) : deactivatePackagePlan(id));
    revalidatePath('/services');
    return { ok: true, data: undefined };
  } catch (error) {
    return { ok: false, error: await packErrorMessage(error) };
  }
}
